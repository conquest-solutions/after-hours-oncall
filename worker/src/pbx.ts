import { agentExts, type Env } from "./env";
import { last10 } from "./phone";

/** A recording of a call into the AI agent (3CX XAPI `Recordings`). */
export interface AgentRecording {
  Id: number;
  StartTime: string | null;
  EndTime: string | null;
  FromCallerNumber: string | null;
  FromDisplayName: string | null;
  ToDn: string | null;
  IsTranscribed: boolean | null;
  Transcription: string | null;
  Summary: string | null;
}

/** One row of the 3CX call log report (`ReportCallLogData/Pbx.GetCallLogData`). */
export interface CallSegment {
  StartTime: string | null;
  Answered: boolean | null;
  SourceDn: string | null;
  SourceCallerId: string | null;
  DestinationDn: string | null;
  DestinationCallerId: string | null;
  DestinationDisplayName: string | null;
  Reason: string | null;
  /** ISO 8601 duration, e.g. "PT2M19.27S". */
  TalkingDuration?: string | null;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Read-only 3CX XAPI client. One token per run; on 401 (the PBX rate-limits
 * token use) it waits, gets a fresh token and retries once.
 */
export interface RingGroupInfo {
  Number: string;
  Name: string;
  RingStrategy: string;
  RingTime: number;
  ForwardNoAnswer: { To: string; Number: string } | null;
  Members: { Number: string; Name?: string }[];
}

export interface AgentSettings {
  SystemPrompt: string;
  FirstMessage: string;
  BossInterruptionSettings: { Interrupt: { Instructions: string; Action: string } } & Record<string, unknown>;
  [k: string]: unknown;
}

export class Pbx {
  private token: string | null = null;
  constructor(private env: Env) {}

  private async getToken(): Promise<string> {
    const res = await fetch(`https://${this.env.PBX_HOST}/connect/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: this.env.PBX_CLIENT_ID,
        client_secret: this.env.PBX_CLIENT_SECRET,
        grant_type: "client_credentials",
      }),
    });
    if (!res.ok) throw new Error(`3CX token: HTTP ${res.status}`);
    const body = (await res.json()) as { access_token: string };
    return body.access_token;
  }

  /** Read-only status of one extension (used to see why a transfer didn't start). */
  async userStatus(number: string): Promise<unknown> {
    const q = new URLSearchParams({
      $filter: `Number eq '${number}'`,
      $select: "Number,CurrentProfileName,IsRegistered,QueueStatus",
    });
    const body = await this.get<{ value: unknown[] }>(`Users?${q}`);
    return body.value[0] ?? null;
  }

  /** Current status (forwarding profile) of each extension, e.g. "Available", "Away". Read-only. */
  async statuses(numbers: string[]): Promise<Record<string, string>> {
    if (!numbers.length) return {};
    const f = numbers.map((n) => `Number eq '${n}'`).join(" or ");
    const q = new URLSearchParams({ $filter: f, $select: "Number,CurrentProfileName" });
    const body = await this.get<{ value: { Number: string; CurrentProfileName: string }[] }>(`Users?${q}`);
    return Object.fromEntries(body.value.map((u) => [u.Number, u.CurrentProfileName]));
  }

  /** A ring group's settings and members (health check for 8010). */
  async ringGroup(number: string): Promise<RingGroupInfo | null> {
    const q = `$filter=Number eq '${number}'&$select=Number,Name,RingStrategy,RingTime,ForwardNoAnswer&$expand=Members($select=Number,Name)`;
    const body = await this.get<{ value: RingGroupInfo[] }>(`RingGroups?${q.replace(/ /g, "%20")}`);
    return body.value[0] ?? null;
  }

  /** The AI agent's user id and AgentSettings (prompt, greeting, transfer rules). */
  async agent(number: string): Promise<{ id: number; settings: AgentSettings }> {
    const q = `$filter=Number eq '${number}'&$select=Id,AgentSettings`;
    const body = await this.get<{ value: { Id: number; AgentSettings: AgentSettings }[] }>(`Users?${q.replace(/ /g, "%20")}`);
    const u = body.value[0];
    if (!u) throw new Error(`3CX: no user ${number}`);
    return { id: u.Id, settings: u.AgentSettings };
  }

  /** Write the AI agent's AgentSettings (the whole object). The only 3CX write the Worker makes. */
  async setAgentSettings(id: number, settings: AgentSettings): Promise<void> {
    for (let attempt = 0; attempt < 2; attempt++) {
      this.token ??= await this.getToken();
      const res = await fetch(`https://${this.env.PBX_HOST}/xapi/v1/Users(${id})`, {
        method: "PATCH",
        headers: { authorization: `Bearer ${this.token}`, "content-type": "application/json" },
        body: JSON.stringify({ AgentSettings: settings }),
      });
      if (res.status === 401 && attempt === 0) {
        this.token = null;
        await sleep(4000);
        continue;
      }
      if (!res.ok) throw new Error(`3CX PATCH Users(${id}): HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
      return;
    }
    throw new Error("3CX: unauthorized after retry");
  }

  private async get<T>(path: string): Promise<T> {
    for (let attempt = 0; attempt < 2; attempt++) {
      this.token ??= await this.getToken();
      const res = await fetch(`https://${this.env.PBX_HOST}/xapi/v1/${path}`, {
        headers: { authorization: `Bearer ${this.token}`, accept: "application/json" },
      });
      if (res.status === 401 && attempt === 0) {
        this.token = null;
        await sleep(4000);
        continue;
      }
      if (res.status === 403) {
        throw new Error(
          "3CX 403: the token is not System Owner. Check that the Worker's IP range is in the admin IP whitelist.",
        );
      }
      if (!res.ok) throw new Error(`3CX GET ${path.split("?")[0]}: HTTP ${res.status}`);
      return (await res.json()) as T;
    }
    throw new Error("3CX: unauthorized after retry");
  }

  /** Recordings of calls answered by the AI agent that started after `since`. */
  async agentRecordings(since: Date): Promise<AgentRecording[]> {
    const q = new URLSearchParams({
      $filter: `(${agentExts(this.env).map((x) => `ToDn eq '${x}'`).join(" or ")}) and StartTime ge ${since.toISOString()}`,
      $orderby: "StartTime asc",
      $top: "50",
      $select:
        "Id,StartTime,EndTime,FromCallerNumber,FromDisplayName,ToDn,IsTranscribed,Transcription,Summary",
    });
    const body = await this.get<{ value: AgentRecording[] }>(`Recordings?${q}`);
    return body.value;
  }

  /**
   * Call-log rows from this caller in the window after the AI call started.
   * Uses the call log report: on this build `CallHistoryView` is stale (it stops in 2025)
   * and returns HTTP 500 when filtered by time.
   */
  async segmentsFrom(callerNumber: string, from: Date, to: Date): Promise<CallSegment[]> {
    const iso = (d: Date) => d.toISOString().replace(/\.\d{3}Z$/, "Z");
    const fn =
      `ReportCallLogData/Pbx.GetCallLogData(periodFrom=${iso(from)},periodTo=${iso(to)},` +
      `sourceType=0,sourceFilter='',destinationType=0,destinationFilter='',callsType=0,` +
      `callTimeFilterType=0,callTimeFilterFrom='0:00:0',callTimeFilterTo='0:00:0',hidePcalls=false)`;
    const body = await this.get<{ value: CallSegment[] }>(`${fn}?$top=500`);
    const want = last10(callerNumber);
    return body.value.filter(
      (r) => r.SourceDn === callerNumber || (want.length >= 7 && last10(r.SourceCallerId) === want),
    );
  }
}

/**
 * Did a person pick up after the AI handed off? Only an answered segment on one of our own 3CX extensions or
 * queue agents counts. A leg to an outside number never counts: 3CX can't tell a person from that phone's voicemail
 * (decided 2026-12-15, e.g. 8006 ending on Matt Teli's cell). Those legs are listed by `outsideLegs` instead.
 */
/**
 * A test call: it came in on a test number ("Via trunk: Telnyx (+17702994626)" in the call log),
 * or it never touched a trunk (dialed from a 3CX extension, e.g. a test of 8101). No call log rows → not a test.
 */
export function isTestCall(segments: CallSegment[], dids: string[]): boolean {
  if (!segments.length) return false;
  if (segments.some((s) => dids.some((d) => s.Reason?.includes(`(${d})`)))) return true;
  // Internal = the call's first leg didn't come in on a trunk. Later legs can go out on one (8101 → 5001 → Matt's cell).
  const first = [...segments].sort((a, b) => (a.StartTime ?? "").localeCompare(b.StartTime ?? ""))[0];
  return !/Inbound:|Via trunk/.test(first.Reason ?? "");
}

export function humanAnswered(segments: CallSegment[], aiExt: string, ignoreDns: string[]): boolean {
  return whoAnswered(segments, aiExt, ignoreDns) !== null;
}

/**
 * 8xxx on this PBX are system numbers, never a person: ring groups (8000, 8010, 8911), menus (8002, 8007, 8008),
 * queues (8003, 8005, 8006) and AI agents (8100, 8101). 3CX logs a queue as "answered" while the caller waits in
 * it, so a queue segment must not count as a person picking up. 7xxx are conference rooms.
 */
const isSystemDn = (dn: string | null) => /^[78]\d{3}$/.test(dn ?? "");

/** The person who picked up after the hand-off, e.g. "Thomas Rowlinson (3001)", or null if nobody did. */
export function whoAnswered(segments: CallSegment[], aiExt: string, ignoreDns: string[]): string | null {
  const skip = new Set([aiExt, ...ignoreDns]);
  const s = segments.find(
    (s) =>
      s.Answered === true &&
      !skip.has(s.DestinationDn ?? "") &&
      !isSystemDn(s.DestinationDn) &&
      !isEmergencyNumber(s.DestinationCallerId) &&
      !isEmergencyNumber(s.DestinationDn) &&
      !isVoicemail(s) &&
      !isExternal(s),
  );
  if (!s) return null;
  return s.DestinationDisplayName?.trim() || (s.DestinationDn ? `ext ${s.DestinationDn}` : "someone");
}

/** Outside numbers we know by name (last 10 digits). */
export const OUTSIDE_NAMES: Record<string, string> = {
  "6787706393": "Matt Teli's cell", // where managers queue 8006 ends when nobody answers
};

/** The outside numbers the call was sent to after the hand-off, e.g. ["Matt Teli's cell (678-770-6393)"]. */
export function outsideLegs(segments: CallSegment[]): string[] {
  const out: string[] = [];
  for (const s of segments) {
    if (!isExternal(s) || isEmergencyNumber(s.DestinationCallerId) || isEmergencyNumber(s.DestinationDn)) continue;
    const digits = (s.DestinationCallerId || s.DestinationDn || "").replace(/\D/g, "").slice(-10);
    if (digits.length < 7) continue;
    const dashed = digits.length === 10 ? `${digits.slice(0, 3)}-${digits.slice(3, 6)}-${digits.slice(6)}` : digits;
    const label = OUTSIDE_NAMES[digits] ? `${OUTSIDE_NAMES[digits]} (${dashed})` : dashed;
    if (!out.includes(label)) out.push(label);
  }
  return out;
}

/** Extensions, queues and IVRs are 3–4 digit DNs; anything else answered (a trunk leg) went to an outside number. */
function isExternal(s: CallSegment): boolean {
  return !/^\d{3,4}$/.test(s.DestinationDn ?? "");
}

export function talkSeconds(iso: string | null | undefined): number {
  const m = /^PT(?:(\d+)H)?(?:(\d+)M)?(?:([\d.]+)S)?$/.exec(iso ?? "");
  if (!m) return 0;
  return Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0);
}

/** 3CX logs a call that lands in a voicemail box as "Answered" (destination "Voicemail Box (3000)"). */
function isVoicemail(s: CallSegment): boolean {
  return /^voicemail\b/i.test(s.DestinationDisplayName ?? "");
}

/** A transfer to 911/933 is not our on-call team picking up. */
function isEmergencyNumber(n: string | null): boolean {
  const d = (n ?? "").replace(/\D/g, "");
  return d === "911" || d === "933" || d === "1911";
}
