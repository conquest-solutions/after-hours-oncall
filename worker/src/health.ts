import { reportFailure } from "./sentry";
/**
 * Health monitor: everything that can quietly break the after-hours system.
 * Runs every 5 minutes from the cron. A failing check posts to Slack once, reminds every 2 hours while it stays
 * broken, and posts again when it recovers. If Slack itself fails, it opens an Accelo ticket instead.
 */
import { Accelo } from "./accelo";
import type { Env } from "./env";
import { Pbx } from "./pbx";
import { easternNow, shifts, type ScheduleEntry } from "./schedule";
import { esc, postSlack } from "./slack";
import { liveMode, modeAt, type PromptMode } from "./overnight";
import { savedShifts } from "./shiftNotice";

export interface Check {
  name: string;
  ok: boolean;
  detail: string;
  fix?: string;
}

const REMIND_MS = 2 * 3600_000;
/** The Worker reads the Hub every 10 minutes; a copy older than this means the reads are failing. */
export const SCHEDULE_STALE_MS = 2 * 3600_000;
/** The sweep runs every minute. */
export const SWEEP_STALE_MS = 10 * 60_000;

export const RING_GROUP = { number: "8010", strategy: "RingAll", ringTime: 60, noAnswerTo: "8006" };

export interface SweepHealth {
  at: string;
  ok: boolean;
  error?: string;
  /** Calls that failed on this run (ticket or match errors). */
  failed: { recordingId: number; detail: string }[];
}

/** Checks on the saved schedule. Pure, so it's testable. Nothing about future shifts: only today's. */
export function scheduleChecks(
  saved: { receivedAt: string; source?: string; entries: ScheduleEntry[]; warnings: string[] } | null,
  now: Date,
  probe: { status: number; error?: string } | null = null,
): Check[] {
  const why = probe?.error ? ` Last Hub reply: HTTP ${probe.status} ${probe.error.slice(0, 120)}` : "";
  if (!saved || saved.source !== "hub") {
    return [{ name: "hub", ok: false, detail: `The Worker hasn't read the on-call schedule from the Hub yet.${why}`, fix: "Check the HUB_API_KEY secret and the key's permissions in the Hub." }];
  }
  const out: Check[] = [];
  const age = now.getTime() - new Date(saved.receivedAt).getTime();
  out.push({
    name: "hub",
    ok: age <= SCHEDULE_STALE_MS,
    detail: age <= SCHEDULE_STALE_MS
      ? "The Worker is reading the on-call schedule from the Hub."
      : `The Worker hasn't read the Hub for ${Math.round(age / 3600_000)} hours (last ${saved.receivedAt}); using that copy.${why}`,
    fix: "Check the HUB_API_KEY secret and the key's permissions in the Hub.",
  });
  // Day-of only: today's shift needs a help desk tech. Fri covers that weekend's Friday evening
  // (it rides on Saturday's row); Sat/Sun and any day with its own row (holidays) are checked as themselves.
  const all = shifts(saved.entries);
  const today = easternNow(now).date;
  const d = new Date(`${today}T12:00:00Z`);
  const dow = d.getUTCDay();
  const own = all.find((x) => x.date === today);
  let checkDate: string | null = null;
  if (own) checkDate = today;
  else if (dow === 0 || dow === 6) checkDate = today;
  else if (dow === 5) {
    d.setUTCDate(d.getUTCDate() + 1);
    checkDate = d.toISOString().slice(0, 10);
  }
  if (checkDate) {
    const s = all.find((x) => x.date === checkDate);
    const ok = !!s?.ext;
    out.push({
      name: "schedule-today",
      ok,
      detail: ok ? `Today's on-call shift has a help desk tech (${s!.tech ?? s!.ext}).` : "Nobody (no help desk tech) is on call in the Hub for today's shift.",
      fix: "Add today's on-call shift in the Hub (Field → On-call). Without it, emergencies go straight to the managers queue.",
    });
  }
  return out;
}

export function sweepCheck(h: SweepHealth | null, now: Date): Check[] {
  if (!h) return [{ name: "sweep", ok: false, detail: "The ticket sweep hasn't run yet.", fix: "Check the Worker's cron trigger in Cloudflare." }];
  const age = now.getTime() - new Date(h.at).getTime();
  const out: Check[] = [
    {
      name: "sweep",
      ok: h.ok && age <= SWEEP_STALE_MS,
      detail: !h.ok
        ? `The ticket sweep is failing: ${h.error}`
        : age > SWEEP_STALE_MS
          ? `The ticket sweep hasn't run for ${Math.round(age / 60_000)} minutes.`
          : "Ticket sweep is running.",
      fix: !h.ok ? "Usually a 3CX key or IP-restriction problem: see the 3CX check." : "Check the Worker's cron trigger in Cloudflare.",
    },
    {
      name: "tickets",
      ok: h.failed.length === 0,
      detail: h.failed.length
        ? `Couldn't make a ticket for ${h.failed.length} call(s): ${h.failed.map((f) => `recording ${f.recordingId}: ${f.detail}`).join("; ").slice(0, 400)}`
        : "Tickets are being created.",
      fix: "The Worker retries every minute. If it keeps failing, check the Accelo check and the 3CX recording.",
    },
  ];
  return out;
}

const REQUIRED: (keyof Env)[] = [
  "PBX_CLIENT_ID", "PBX_CLIENT_SECRET", "ACCELO_DEPLOYMENT", "ACCELO_CLIENT_ID", "ACCELO_CLIENT_SECRET",
  "SLACK_WEBHOOK_URL", "HUB_API_KEY", "RUN_TOKEN",
];

const MODE_WORDS: Record<PromptMode, string> = {
  day: "the day version (transfers emergencies)",
  overnight_rate: "overnight with the rate question (no transfers)",
  overnight_norate: "overnight without the rate question (no transfers)",
};

/** The AI agent has the version that should be live now (overnight mode). Allows 3 minutes around the switch. */
export function promptCheck(live: PromptMode | null, want: PromptMode, wantSoon: PromptMode, swapOff: boolean): Check {
  const fix = "Check the Worker log for prompt_switched / prompt_swap_error. To stop the switching, set PROMPT_SWAP=off.";
  if (swapOff) return { name: "ai-prompt", ok: true, detail: "Overnight switching is off (PROMPT_SWAP=off)." };
  if (live === null) {
    return {
      name: "ai-prompt",
      ok: false,
      detail: "The AI agent's prompt doesn't match any version in the repo (edited by hand?), so the Worker won't switch it between day and overnight.",
      fix: "Put the repo's docs/ai-agent version back on ext 8100, or update the repo and redeploy the Worker.",
    };
  }
  if (live === want || live === wantSoon) return { name: "ai-prompt", ok: true, detail: `The AI agent is on ${MODE_WORDS[live]}.` };
  return { name: "ai-prompt", ok: false, detail: `The AI agent is on ${MODE_WORDS[live]}, but should be on ${MODE_WORDS[want]}.`, fix };
}

export async function runChecks(env: Env, now = new Date()): Promise<Check[]> {
  const checks: Check[] = [];
  const missing = REQUIRED.filter((k) => !String(env[k] ?? "") || String(env[k]).startsWith("REPLACE_WITH_"));
  checks.push({
    name: "config",
    ok: missing.length === 0,
    detail: missing.length ? `Worker settings missing: ${missing.join(", ")}` : "All Worker settings are present.",
    fix: "Cloudflare → Workers → after-hours-oncall → Settings → Variables and Secrets.",
  });

  // 3CX: the API key works and ring group 8010 is set up as designed.
  try {
    const rg = await new Pbx(env).ringGroup(RING_GROUP.number);
    const problems: string[] = [];
    if (!rg) problems.push(`ring group ${RING_GROUP.number} is missing`);
    else {
      if (rg.RingStrategy !== RING_GROUP.strategy) problems.push(`strategy is ${rg.RingStrategy}, not ${RING_GROUP.strategy}`);
      if (rg.RingTime !== RING_GROUP.ringTime) problems.push(`ring time is ${rg.RingTime} s, not ${RING_GROUP.ringTime}`);
      if (rg.ForwardNoAnswer?.Number !== RING_GROUP.noAnswerTo) problems.push(`no-answer goes to ${rg.ForwardNoAnswer?.To} ${rg.ForwardNoAnswer?.Number ?? ""}, not queue ${RING_GROUP.noAnswerTo}`);
      if (!rg.Members.length) problems.push("it has no members");
    }
    checks.push({ name: "3cx", ok: true, detail: "3CX API key works." });
    const sh = await savedShifts(env);
    const { settings } = await new Pbx(env).agent(env.AI_AGENT_EXT);
    checks.push(
      promptCheck(
        liveMode(settings),
        (await modeAt(env, now, sh)).mode,
        (await modeAt(env, new Date(now.getTime() - 3 * 60_000), sh)).mode,
        env.PROMPT_SWAP === "off",
      ),
    );
    checks.push({
      name: "ring-group",
      ok: problems.length === 0,
      detail: problems.length ? `Ring group ${RING_GROUP.number}: ${problems.join("; ")}.` : `Ring group ${RING_GROUP.number} is set up.`,
      fix: `3CX admin → Ring Groups → ${RING_GROUP.number}: Ring All, ${RING_GROUP.ringTime} s, no answer → queue ${RING_GROUP.noAnswerTo}.`,
    });
  } catch (e) {
    checks.push({
      name: "3cx",
      ok: false,
      detail: `The Worker can't use the 3CX API: ${String(e)}`,
      fix: "Check the anservice API key in 3CX (Integrations → API) and the Worker secret PBX_CLIENT_SECRET.",
    });
  }

  try {
    await new Accelo(env).ping();
    checks.push({ name: "accelo", ok: true, detail: "Accelo API keys work." });
  } catch (e) {
    checks.push({
      name: "accelo",
      ok: false,
      detail: `The Worker can't use the Accelo API, so tickets can't be created: ${String(e)}`,
      fix: "Check the Accelo API application and the Worker secrets ACCELO_CLIENT_ID / ACCELO_CLIENT_SECRET.",
    });
  }

  const rawSched = await env.STATE.get("schedule");
  const saved = rawSched ? JSON.parse(rawSched) : null;
  const rawProbe = await env.STATE.get("hub:probe");
  checks.push(...scheduleChecks(saved, now, rawProbe ? JSON.parse(rawProbe) : null));

  const rawSweep = await env.STATE.get("health:sweep");
  checks.push(...sweepCheck(rawSweep ? JSON.parse(rawSweep) : null, now));
  if (checks.some((c) => !c.ok)) reportFailure("health_failed");
  return checks;
}

interface AlertState {
  since: string;
  lastSent: string;
  detail: string;
}

/** Post new failures, 2-hourly reminders and recoveries. Returns the messages it sent. */
/** A check must fail this many runs in a row (checks run every 5 min) before Slack hears about it: blips stay quiet. */
export const FAILS_BEFORE_ALERT = 3;

export async function reportChecks(env: Env, checks: Check[], now = new Date()): Promise<string[]> {
  const sent: string[] = [];
  for (const c of checks) {
    const key = `alert:${c.name}`;
    const raw = await env.STATE.get(key);
    const prev: AlertState | null = raw ? JSON.parse(raw) : null;
    const failKey = `fails:${c.name}`;
    if (c.ok) {
      await env.STATE.delete(failKey);
    } else if (!prev) {
      const fails = Number((await env.STATE.get(failKey)) ?? 0) + 1;
      await env.STATE.put(failKey, String(fails), { expirationTtl: 3600 });
      if (fails < FAILS_BEFORE_ALERT) continue;
    }
    if (!c.ok) {
      const due = !prev || now.getTime() - new Date(prev.lastSent).getTime() >= REMIND_MS || prev.detail !== c.detail;
      if (!due) continue;
      const text =
        `:warning: *After-hours system problem${prev ? " (still broken)" : ""}:* ${esc(c.detail)}` +
        (c.fix ? `\n*Fix:* ${esc(c.fix)}` : "") +
        (prev ? `\n_Broken since ${prev.since}._` : "");
      await alert(env, text, c);
      sent.push(text);
      await env.STATE.put(key, JSON.stringify({ since: prev?.since ?? now.toISOString(), lastSent: now.toISOString(), detail: c.detail }));
    } else if (prev) {
      const text = `:white_check_mark: *After-hours system recovered:* ${esc(c.detail)}`;
      await alert(env, text, c);
      sent.push(text);
      await env.STATE.delete(key);
    }
  }
  return sent;
}

/** One-off events (not checks): e.g. the AI agent didn't start and the call went to the old menu. */
/** Post a ready-made Slack message (already escaped), with the same Accelo fallback if Slack fails. */
export async function reportRaw(env: Env, text: string, name = "event"): Promise<void> {
  await alert(env, text, { name, ok: false, detail: text });
}

export async function reportEvent(env: Env, text: string): Promise<void> {
  await alert(env, `:warning: *After-hours system problem:* ${esc(text)}`, { name: "event", ok: false, detail: text });
}

/** Slack first; if Slack fails, an Accelo ticket (at most one every 6 hours) so the failure isn't silent. */
async function alert(env: Env, text: string, c: Check): Promise<void> {
  try {
    if (!env.SLACK_WEBHOOK_URL) throw new Error("SLACK_WEBHOOK_URL is not set");
    await postSlack(env.SLACK_WEBHOOK_URL, { text });
    await env.STATE.delete("alert:slack-down");
  } catch (e) {
    reportFailure("slack_failed");
    console.log(JSON.stringify({ event: "slack_failed", error: String(e), alert: text }));
    if (await env.STATE.get("alert:slack-down")) return;
    try {
      await new Accelo(env).createIssue({
        title: "After-hours system: Slack alerts are failing",
        typeId: 14,
        priorityId: 2,
        companyId: env.ACCELO_PLACEHOLDER_COMPANY_ID,
        affiliationId: env.ACCELO_PLACEHOLDER_AFFILIATION_ID,
        description:
          `The after-hours Worker couldn't post to Slack (${String(e)}).\n\n` +
          `Alert it was trying to send:\n${text.replace(/[*_]/g, "")}\n\n` +
          "Fix: check the Slack incoming webhook (Worker secret SLACK_WEBHOOK_URL). Emergency alerts aren't reaching Slack until it's fixed.",
      });
      await env.STATE.put("alert:slack-down", new Date().toISOString(), { expirationTtl: 6 * 3600 });
    } catch (e2) {
      reportFailure("alert_fallback_failed");
      console.log(JSON.stringify({ event: "alert_fallback_failed", error: String(e2), check: c.name }));
    }
  }
}

