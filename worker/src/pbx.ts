import type { Env } from "./env";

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

/** One segment of `CallHistoryView`. */
export interface CallSegment {
  SegmentStartTime: string;
  CallAnswered: boolean | null;
  DstDn: string | null;
  DstDisplayName: string | null;
  DstExternal: boolean;
  DstCallerNumber: string | null;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Read-only 3CX XAPI client. One token per run; on 401 (the PBX rate-limits
 * token use) it waits, gets a fresh token and retries once.
 */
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
      $filter: `ToDn eq '${this.env.AI_AGENT_EXT}' and StartTime ge ${since.toISOString()}`,
      $orderby: "StartTime asc",
      $top: "50",
      $select:
        "Id,StartTime,EndTime,FromCallerNumber,FromDisplayName,ToDn,IsTranscribed,Transcription,Summary",
    });
    const body = await this.get<{ value: AgentRecording[] }>(`Recordings?${q}`);
    return body.value;
  }

  /** Call segments from this caller in the window after the AI call started. */
  async segmentsFrom(callerNumber: string, from: Date, to: Date): Promise<CallSegment[]> {
    const safe = callerNumber.replace(/'/g, "''");
    const q = new URLSearchParams({
      $filter:
        `SrcCallerNumber eq '${safe}' and SegmentStartTime ge ${from.toISOString()}` +
        ` and SegmentStartTime le ${to.toISOString()}`,
      $select: "SegmentStartTime,CallAnswered,DstDn,DstDisplayName,DstExternal,DstCallerNumber",
      $top: "100",
    });
    const body = await this.get<{ value: CallSegment[] }>(`CallHistoryView?${q}`);
    return body.value;
  }
}

/**
 * Did a person pick up after the AI handed off? Any answered segment to
 * something other than the AI agent and the IVRs counts (an extension, a
 * queue agent, or the on-call tech's mobile via ext 5000's forwarding).
 */
export function humanAnswered(segments: CallSegment[], aiExt: string, ignoreDns: string[]): boolean {
  const skip = new Set([aiExt, ...ignoreDns]);
  return segments.some(
    (s) =>
      s.CallAnswered === true &&
      !skip.has(s.DstDn ?? "") &&
      !isEmergencyNumber(s.DstCallerNumber) &&
      !isEmergencyNumber(s.DstDn),
  );
}

/** A transfer to 911/933 is not our on-call team picking up. */
function isEmergencyNumber(n: string | null): boolean {
  const d = (n ?? "").replace(/\D/g, "");
  return d === "911" || d === "933" || d === "1911";
}
