/**
 * Health monitor: everything that can quietly break the after-hours system.
 * Runs every 5 minutes from the cron. A failing check posts to Slack once, reminds every 2 hours while it stays
 * broken, and posts again when it recovers. If Slack itself fails, it opens an Accelo ticket instead.
 */
import { Accelo } from "./accelo";
import type { Env } from "./env";
import { Pbx } from "./pbx";
import { easternNow, parseTab, shifts, type ScheduleEntry } from "./schedule";
import { esc, postSlack } from "./slack";
import { liveMode, promptModeAt, type PromptMode } from "./overnight";
import { savedShifts } from "./shiftNotice";

export interface Check {
  name: string;
  ok: boolean;
  detail: string;
  fix?: string;
}

const REMIND_MS = 2 * 3600_000;
/** The sheet pushes on every change and hourly; allow a missed hour. */
export const SHEET_STALE_MS = 3 * 3600_000;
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

/** Checks on the saved schedule. Pure, so it's testable. */
export function scheduleChecks(
  saved: { receivedAt: string; tabs: string[]; entries: ScheduleEntry[]; warnings: string[] } | null,
  now: Date,
): Check[] {
  if (!saved) {
    return [{ name: "sheet", ok: false, detail: "The Worker has never received the on-call schedule.", fix: "Run pushSchedule in the sheet's Apps Script." }];
  }
  const out: Check[] = [];
  const age = now.getTime() - new Date(saved.receivedAt).getTime();
  out.push({
    name: "sheet",
    ok: age <= SHEET_STALE_MS,
    detail: age <= SHEET_STALE_MS
      ? "The sheet is sending the schedule."
      : `The sheet hasn't sent the schedule for ${Math.round(age / 3600_000)} hours (last ${saved.receivedAt}).`,
    fix: "Open the sheet's Apps Script: check Triggers and the Executions log, then run pushSchedule.",
  });
  out.push({
    name: "sheet-rows",
    ok: saved.warnings.length === 0,
    detail: saved.warnings.length ? `The schedule has problems: ${saved.warnings.slice(0, 5).join("; ")}` : "Every row reads.",
    fix: "Fix those rows in the sheet (one x per group, dates in column A).",
  });
  // Every Saturday in the next 14 days needs a row with a help desk tech.
  const all = shifts(saved.entries);
  const today = easternNow(now).date;
  const missing: string[] = [];
  for (let i = 0; i <= 14; i++) {
    const d = new Date(`${today}T12:00:00Z`);
    d.setUTCDate(d.getUTCDate() + i);
    if (d.getUTCDay() !== 6) continue;
    const date = d.toISOString().slice(0, 10);
    const s = all.find((x) => x.date === date);
    if (!s || !s.ext) missing.push(date);
  }
  out.push({
    name: "sheet-upcoming",
    ok: missing.length === 0,
    detail: missing.length ? `No help desk tech on call for the weekend of ${missing.join(", ")}.` : "The next two weekends are covered.",
    fix: "Add the row (or the x) in the sheet. Without it, emergencies go straight to the managers queue.",
  });
  // From Dec 1, next year's tab must exist.
  const [y, m] = today.split("-").map(Number);
  if (m === 12) {
    const has = saved.tabs.includes(String(y + 1));
    out.push({
      name: "sheet-next-year",
      ok: has,
      detail: has ? `The ${y + 1} tab is there.` : `The sheet has no ${y + 1} tab. The schedule runs out on Dec 31.`,
      fix: `Add a tab named ${y + 1} with the same layout.`,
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
  "SLACK_WEBHOOK_URL", "SCHEDULE_TOKEN", "RUN_TOKEN",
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
        promptModeAt(now, sh).mode,
        promptModeAt(new Date(now.getTime() - 3 * 60_000), sh).mode,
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
  // Re-read with today's parser, so a parser change applies without waiting for the next push.
  if (saved?.rawTabs) {
    const entries: ScheduleEntry[] = [];
    const warnings: string[] = [];
    for (const t of saved.rawTabs as { name: string; values: unknown[][] }[]) {
      const p = parseTab(t.name, t.values);
      entries.push(...p.entries);
      warnings.push(...p.warnings);
    }
    saved.entries = entries;
    saved.warnings = warnings;
  }
  checks.push(...scheduleChecks(saved, now));

  const rawSweep = await env.STATE.get("health:sweep");
  checks.push(...sweepCheck(rawSweep ? JSON.parse(rawSweep) : null, now));
  return checks;
}

interface AlertState {
  since: string;
  lastSent: string;
  detail: string;
}

/** Post new failures, 2-hourly reminders and recoveries. Returns the messages it sent. */
export async function reportChecks(env: Env, checks: Check[], now = new Date()): Promise<string[]> {
  const sent: string[] = [];
  for (const c of checks) {
    const key = `alert:${c.name}`;
    const raw = await env.STATE.get(key);
    const prev: AlertState | null = raw ? JSON.parse(raw) : null;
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
      console.log(JSON.stringify({ event: "alert_fallback_failed", error: String(e2), check: c.name }));
    }
  }
}

