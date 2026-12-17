import type { Accelo } from "./accelo";
import { last10, samePhone } from "./phone";
import type { Env } from "./env";
import { num } from "./env";
import { esc, postSlack } from "./slack";

/**
 * CBSI relay: the answering service (CBSI) emails each message to support@, Accelo turns it into a
 * "Messages" ticket, and the IT team expects a <!channel> post in #it-team. That last hop used to be a
 * Pipedream workflow (Accelo create_issue webhook → TommyBot), which died in the Dec 4 2026 outage.
 *
 * This job polls Accelo instead of waiting for a webhook, so a missed delivery is picked up on the
 * next run. Each ticket is posted once (KV key per ticket). Contact linking is best effort after delivery.
 * Dry run by default (CBSI_RELAY_DRY_RUN): logs the post it would make.
 */

export interface AcceloIssue {
  id: string;
  title: string;
  date_submitted: string; // unix seconds
  description: string;
}

/** "it-team": where CBSI messages go. "on-call": fallback for warnings when #it-team posting is broken. */
export type SlackTarget = "it-team" | "on-call";

export interface CbsiDeps {
  accelo: Pick<Accelo, "searchAffiliations" | "setIssueContact">;
  issuesSince(unixSec: number): Promise<AcceloIssue[]>;
  post(target: SlackTarget, body: { text: string }): Promise<void>;
}

/** Default #it-team channel id, used with SLACK_BOT_TOKEN when no #it-team webhook is set. */
export const IT_TEAM_CHANNEL = "G03MSKYM7";

const set = (v: string | undefined) => !!v && !v.startsWith("REPLACE_WITH_");

/** Settings the relay can't run without. Slack is only required in live mode, so a dry run needs just Accelo. */
export function cbsiMissingConfig(env: Env): string[] {
  const missing = (["ACCELO_DEPLOYMENT", "ACCELO_CLIENT_ID", "ACCELO_CLIENT_SECRET"] as const).filter((k) => !set(env[k]));
  if (!isCbsiRelayDryRun(env) && !set(env.SLACK_IT_TEAM_WEBHOOK_URL) && !set(env.SLACK_BOT_TOKEN)) {
    missing.push("SLACK_IT_TEAM_WEBHOOK_URL or SLACK_BOT_TOKEN" as never);
  }
  return missing;
}

/**
 * Real Slack sender. #it-team: the incoming webhook if set, otherwise chat.postMessage with the bot token
 * (e.g. TommyBot's, which needs chat:write and must be a member of the private channel). On-call: its webhook.
 */
export function cbsiPoster(env: Env, fetcher: typeof fetch = fetch): CbsiDeps["post"] {
  return async (target, body) => {
    if (target === "on-call") {
      if (!set(env.SLACK_WEBHOOK_URL)) throw new Error("SLACK_WEBHOOK_URL is not set");
      return postSlack(env.SLACK_WEBHOOK_URL, body);
    }
    if (set(env.SLACK_IT_TEAM_WEBHOOK_URL)) return postSlack(env.SLACK_IT_TEAM_WEBHOOK_URL!, body);
    if (!set(env.SLACK_BOT_TOKEN)) throw new Error("neither SLACK_IT_TEAM_WEBHOOK_URL nor SLACK_BOT_TOKEN is set");
    const res = await fetcher("https://slack.com/api/chat.postMessage", {
      method: "POST",
      headers: { authorization: `Bearer ${env.SLACK_BOT_TOKEN}`, "content-type": "application/json; charset=utf-8" },
      body: JSON.stringify({ channel: env.SLACK_IT_TEAM_CHANNEL || IT_TEAM_CHANNEL, text: body.text, unfurl_links: false }),
    });
    const j = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
    if (!res.ok || !j.ok) throw new Error(`Slack chat.postMessage: ${j.error ?? `HTTP ${res.status}`}`);
  };
}

export interface CbsiResult {
  ticketId: string;
  action: "posted" | "would_post" | "error";
  detail: string;
}

export interface CbsiRun {
  ok: boolean; // Accelo read worked
  dry: boolean;
  results: CbsiResult[];
  alerts: string[];
  error?: string;
}

/** The first line of every CBSI message for Conquest's account. */
export const DEFAULT_MARKER = "Message for 5011";

const KEEP = 30 * 24 * 3600; // remember posted tickets for 30 days
const OVERLAP_S = 10 * 60; // re-read the last 10 min each run, in case Accelo indexes late
const MAX_BACK_S = 24 * 3600; // never re-read more than a day back
const ALERT_COOLDOWN_S = 6 * 3600;

export const isCbsiRelayDryRun = (env: Env): boolean => env.CBSI_RELAY_DRY_RUN !== "0";

export function isCbsiMessage(description: string | null | undefined, marker = DEFAULT_MARKER): boolean {
  return !!description && description.toLowerCase().includes(marker.toLowerCase());
}

/** Accelo descriptions come with \r\n, padded lines and blank-line runs; tidy them for Slack. */
export function tidy(description: string): string {
  return description
    .replace(/\r/g, "")
    .split("\n")
    .map((l) => l.trimEnd())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Read the callback field only, excluding extensions and numbers in the message text. */
export function cbsiPhone(description: string): string | null {
  const fields = [...description.matchAll(/^[ \t]*(?:ph(?:one)?|callback|call back)[ \t]*#?[ \t]*:[ \t]*(.*)$/gim)];
  if (fields.length !== 1) return null;
  const number = fields[0][1].split(/(?:ext\.?|x)\s*\d/i)[0].trim();
  if (!/^\+?1?[ ().\d-]+$/.test(number) || !/^1?\d{10}$/.test(number.replace(/\D/g, ""))) return null;
  return last10(number);
}

async function lookupContact(accelo: CbsiDeps["accelo"], ten: string): Promise<string | null> {
  // The last four digits stay contiguous across common phone formats. Never infer uniqueness
  // from a full search page, or match on the suffix alone.
  const rows = await accelo.searchAffiliations(ten.slice(-4));
  if (rows.length >= 50) return null;
  const ids = new Set(rows.filter(a => samePhone(a.phone, ten) || samePhone(a.mobile, ten)).map(a => a.id));
  return ids.size === 1 ? [...ids][0] : null;
}

/** Same opening as the old TommyBot post, with the message body (escaped) and a link to the ticket. */
export function cbsiMessage(ticketId: string, description: string, ticketUrl: string | null): { text: string } {
  const lines = [
    `<!channel> New message from Answering Service: Ticket #${esc(ticketId)}`,
    esc(tidy(description)),
    ticketUrl ? `<${ticketUrl}|Open ticket #${esc(ticketId)} in Accelo>` : null,
  ];
  return { text: lines.filter(Boolean).join("\n") };
}

export function ticketUrl(env: Env, id: string): string | null {
  return env.ACCELO_DEPLOYMENT ? `https://${env.ACCELO_DEPLOYMENT}.accelo.com/?action=view_issue&id=${id}` : null;
}

/** Health for GET /health: stale when no successful relay run within CBSI_STALE_MIN. */
export async function cbsiHealth(env: Env, now = new Date()): Promise<{ ok: boolean; lastOk: string | null; ageMin: number | null }> {
  const lastOk = await env.STATE.get("cbsi:lastOk");
  if (!lastOk) return { ok: false, lastOk: null, ageMin: null };
  const ageMin = (now.getTime() - new Date(lastOk).getTime()) / 60_000;
  return { ok: ageMin <= num(env.CBSI_STALE_MIN, 15), lastOk, ageMin: Math.round(ageMin) };
}

export async function relayCbsi(env: Env, deps: CbsiDeps, now = new Date()): Promise<CbsiRun> {
  const dry = isCbsiRelayDryRun(env);
  const run: CbsiRun = { ok: false, dry, results: [], alerts: [] };

  if (await env.STATE.get("lock:cbsi")) return { ...run, ok: true, error: "another run holds the lock" };
  await env.STATE.put("lock:cbsi", now.toISOString(), { expirationTtl: 120 });

  try {
    const nowS = Math.floor(now.getTime() / 1000);
    const stored = Number(await env.STATE.get("cbsi:cursor"));
    // First run: start a short way back so deploying doesn't replay old tickets into the channel.
    const cursor = Number.isFinite(stored) && stored > 0 ? stored : nowS - num(env.CBSI_FIRST_RUN_LOOKBACK_MIN, 30) * 60;
    const since = Math.max(cursor - OVERLAP_S, nowS - MAX_BACK_S);

    let issues: AcceloIssue[];
    try {
      issues = await deps.issuesSince(since);
    } catch (e) {
      run.error = `Accelo read failed: ${String(e)}`;
      await failStreak(env, deps, run, now);
      return run;
    }
    run.ok = true;
    await env.STATE.delete("cbsi:failStreak");
    await env.STATE.put("cbsi:lastOk", now.toISOString());

    const marker = env.CBSI_MARKER || DEFAULT_MARKER;
    const prefix = dry ? "cbsi:dry:" : "cbsi:posted:";
    const alertAfterS = num(env.CBSI_ALERT_AFTER_MIN, 15) * 60;
    let oldestFailed = Infinity;
    const overdue: string[] = [];

    const cbsi = issues
      .filter((i) => isCbsiMessage(i.description, marker))
      .sort((a, b) => Number(a.date_submitted) - Number(b.date_submitted));

    const contacts = new Map<string, string | null>();
    for (const issue of cbsi) {
      if (await env.STATE.get(prefix + issue.id)) continue;
      const msg = cbsiMessage(issue.id, issue.description, ticketUrl(env, issue.id));
      if (dry) {
        console.log(JSON.stringify({ job: "cbsi-relay", dry: true, ticketId: issue.id, wouldPost: msg }));
        await env.STATE.put(prefix + issue.id, now.toISOString(), { expirationTtl: KEEP });
        run.results.push({ ticketId: issue.id, action: "would_post", detail: "dry run" });
        continue;
      }
      try {
        await deps.post("it-team", msg);
        await env.STATE.put(prefix + issue.id, now.toISOString(), { expirationTtl: KEEP });
        run.results.push({ ticketId: issue.id, action: "posted", detail: "" });
      } catch (e) {
        // Not remembered: the next run retries it.
        const submitted = Number(issue.date_submitted);
        oldestFailed = Math.min(oldestFailed, submitted);
        if (nowS - submitted >= alertAfterS) overdue.push(issue.id);
        run.results.push({ ticketId: issue.id, action: "error", detail: String(e) });
        continue;
      }

      const ten = cbsiPhone(issue.description);
      if (!ten) continue;
      try {
        if (!contacts.has(ten)) contacts.set(ten, await lookupContact(deps.accelo, ten));
        const id = contacts.get(ten);
        if (id) await deps.accelo.setIssueContact(issue.id, id);
      } catch {
        console.warn(JSON.stringify({ job: "cbsi-relay", event: "contact_link_failed", ticketId: issue.id }));
      }
    }

    // Advance the cursor, but not past a ticket that still has to be posted.
    const next = Number.isFinite(oldestFailed) ? Math.min(oldestFailed, nowS) : Math.max(nowS, cursor);
    await env.STATE.put("cbsi:cursor", String(next));

    if (overdue.length) {
      await alert(
        env,
        deps,
        run,
        "cbsi:alerted:post",
        `:warning: CBSI relay: answering-service ticket(s) ${overdue.map((t) => `#${t}`).join(", ")} have not reached #it-team ` +
          `after ${Math.round(alertAfterS / 60)} min. Check the tickets in Accelo and the relay Worker's logs.`,
        now,
      );
    }
  } finally {
    await env.STATE.delete("lock:cbsi");
  }

  for (const r of run.results) console.log(JSON.stringify({ job: "cbsi-relay", dry, ...r }));
  if (run.error) console.log(JSON.stringify({ job: "cbsi-relay", dry, error: run.error }));
  return run;
}

/** Count failed Accelo reads; alert once the relay has been blind for CBSI_ALERT_AFTER_MIN. */
async function failStreak(env: Env, deps: CbsiDeps, run: CbsiRun, now: Date): Promise<void> {
  const first = (await env.STATE.get("cbsi:failStreak")) ?? now.toISOString();
  await env.STATE.put("cbsi:failStreak", first);
  const minutes = (now.getTime() - new Date(first).getTime()) / 60_000;
  if (minutes >= num(env.CBSI_ALERT_AFTER_MIN, 15)) {
    await alert(
      env,
      deps,
      run,
      "cbsi:alerted:read",
      `:warning: CBSI relay: can't read Accelo for ${Math.round(minutes)} min, so new answering-service tickets ` +
        `are not reaching #it-team. Last error: ${esc(run.error ?? "unknown")}`,
      now,
    );
  }
}

/**
 * Alerts go to #it-team first; if that webhook is the thing that's broken, to the on-call channel.
 * One alert per kind every 6 h. Alerts are sent in dry run too: they report a real fault.
 */
async function alert(env: Env, deps: CbsiDeps, run: CbsiRun, key: string, text: string, now: Date): Promise<void> {
  if (await env.STATE.get(key)) return;
  for (const target of ["it-team", "on-call"] as const) {
    try {
      await deps.post(target, { text });
      await env.STATE.put(key, now.toISOString(), { expirationTtl: ALERT_COOLDOWN_S });
      run.alerts.push(text);
      return;
    } catch {
      // try the next channel
    }
  }
  console.log(JSON.stringify({ job: "cbsi-relay", alertUndelivered: text }));
}
