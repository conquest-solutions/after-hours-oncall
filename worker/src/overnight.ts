import { reportFailure } from "./sentry";
import { Accelo } from "./accelo";
import { slackUrlFor, type Env } from "./env";
import { Pbx, type AgentSettings } from "./pbx";
import {
  DAY_FIRST_MESSAGE,
  DAY_PROMPT,
  OVERNIGHT_FIRST_MESSAGE,
  OVERNIGHT_INTERRUPT,
  OVERNIGHT_NORATE_PROMPT,
  OVERNIGHT_RATE_PROMPT,
} from "./prompts.generated";
import { easternNow, SHIFT, type Shift } from "./schedule";
import { esc, postSlack, testTag } from "./slack";

/**
 * Overnight mode (decided 2026-12-14; hours moved to match the published on-call hours 2026-12-17): nobody is rung
 * from 9 PM until 8 AM on weekdays, or until 9 AM (the shift start) on Saturdays, Sundays and holidays. The Worker
 * swaps the AI agent's prompt, greeting and Interrupt rule at 9 PM and back in the morning. The rate is asked overnight only when the morning
 * callback is on a Saturday, Sunday or holiday.
 */
export const OVERNIGHT_START = 21 * 60;
/** Weekday mornings: business hours start. Off mornings end at SHIFT.dayStart (9 AM). */
export const OVERNIGHT_END = 8 * 60;

/** The day agent's Interrupt rule, as set in 3CX (see docs/ai-agent/setup.md). */
export const DAY_INTERRUPT =
  "The caller says it is an emergency AND their latest answer was a clear yes to the after-hours emergency rate. " +
  "A question such as \"how much?\" is not a yes.";

export type PromptMode = "day" | "overnight_rate" | "overnight_norate";

export const MODES: Record<PromptMode, { prompt: string; first: string; interrupt: string }> = {
  day: { prompt: DAY_PROMPT, first: DAY_FIRST_MESSAGE, interrupt: DAY_INTERRUPT },
  overnight_rate: { prompt: OVERNIGHT_RATE_PROMPT, first: OVERNIGHT_FIRST_MESSAGE, interrupt: OVERNIGHT_INTERRUPT },
  overnight_norate: { prompt: OVERNIGHT_NORATE_PROMPT, first: OVERNIGHT_FIRST_MESSAGE, interrupt: OVERNIGHT_INTERRUPT },
};

const addDay = (date: string) => new Date(Date.parse(`${date}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
const dow = (date: string) => new Date(`${date}T12:00:00Z`).getUTCDay();

/** Is the morning of `date` off (Sat, Sun, or a holiday in the schedule: a day shift starting at SHIFT.dayStart)? */
export function morningOff(date: string, shifts: Shift[]): boolean {
  const d = dow(date);
  if (d === 0 || d === 6) return true;
  return shifts.some((s) => s.date === date && s.start === SHIFT.dayStart);
}

/** Which agent version should be live at `at`, and (overnight) the date of the morning callback. */
export function promptModeAt(at: Date, shifts: Shift[]): { mode: PromptMode; morning: string | null } {
  const { date, minutes } = easternNow(at);
  if (minutes >= OVERNIGHT_START) {
    const morning = addDay(date);
    return { mode: morningOff(morning, shifts) ? "overnight_rate" : "overnight_norate", morning };
  }
  const off = morningOff(date, shifts);
  if (minutes >= (off ? SHIFT.dayStart : OVERNIGHT_END)) return { mode: "day", morning: null };
  return { mode: off ? "overnight_rate" : "overnight_norate", morning: date };
}

/**
 * A temporary override for testing, set by hand in KV: `prompt:force` = {"mode":"overnight_norate","until":"<ISO>",
 * "morning":"YYYY-MM-DD"} (give it an expiry). Until then the agent runs that version and calls are treated as taken by
 * it; afterwards everything goes back to the clock on its own.
 */
export async function modeAt(env: Env, at: Date, shifts: Shift[]): Promise<{ mode: PromptMode; morning: string | null }> {
  const raw = await env.STATE.get("prompt:force");
  if (raw) {
    try {
      const f = JSON.parse(raw) as { mode: PromptMode; until: string; morning?: string };
      if (f.mode in MODES && at.getTime() < new Date(f.until).getTime()) {
        return { mode: f.mode, morning: f.mode === "day" ? null : (f.morning ?? null) };
      }
    } catch {
      // a bad override is ignored
    }
  }
  return promptModeAt(at, shifts);
}

/** Which known version the agent has now, or null if it's been edited by hand (or the repo changed). */
export function liveMode(s: AgentSettings): PromptMode | null {
  for (const [mode, v] of Object.entries(MODES) as [PromptMode, (typeof MODES)[PromptMode]][]) {
    if (
      s.SystemPrompt?.trim() === v.prompt &&
      s.FirstMessage === v.first &&
      s.BossInterruptionSettings?.Interrupt?.Instructions === v.interrupt
    ) {
      return mode;
    }
  }
  return null;
}

/** Is the agent's prompt one of the repo's versions (ignoring greeting/Interrupt)? Used before overwriting. */
const knownPrompt = (s: AgentSettings) => Object.values(MODES).some((v) => s.SystemPrompt?.trim() === v.prompt);

export interface SwapResult {
  action: "none" | "switched" | "refused" | "failed" | "off";
  mode: PromptMode;
  detail?: string;
}

/**
 * Put the right version on the agent. Does nothing when it's already right. Won't overwrite a prompt that
 * isn't one of the repo's versions (a hand edit); the health check reports that instead.
 */
export async function applyPromptMode(env: Env, shifts: Shift[], now = new Date()): Promise<SwapResult> {
  const { mode } = await modeAt(env, now, shifts);
  if (env.PROMPT_SWAP === "off") return { action: "off", mode };
  if ((await env.STATE.get("prompt:mode")) === mode) return { action: "none", mode };
  const pbx = new Pbx(env);
  try {
    const { id, settings } = await pbx.agent(env.AI_AGENT_EXT);
    if (liveMode(settings) === mode) {
      await env.STATE.put("prompt:mode", mode);
      return { action: "none", mode };
    }
    if (!knownPrompt(settings)) {
      reportFailure("prompt_refused");
      return { action: "refused", mode, detail: "the agent's prompt was edited by hand" };
    }
    const v = MODES[mode];
    const next: AgentSettings = {
      ...settings,
      SystemPrompt: v.prompt,
      FirstMessage: v.first,
      BossInterruptionSettings: {
        ...settings.BossInterruptionSettings,
        Interrupt: { ...settings.BossInterruptionSettings.Interrupt, Instructions: v.interrupt },
      },
    };
    await pbx.setAgentSettings(id, next);
    const check = await pbx.agent(env.AI_AGENT_EXT);
    if (liveMode(check.settings) !== mode) throw new Error("read-back doesn't match after the switch");
    await env.STATE.put("prompt:mode", mode);
    await env.STATE.put("prompt:switched", JSON.stringify({ mode, at: now.toISOString() }));
    await env.STATE.delete("prompt:fail-alerted");
    await env.STATE.delete("prompt:fails");
    console.log(JSON.stringify({ event: "prompt_switched", mode }));
    return { action: "switched", mode };
  } catch (e) {
    reportFailure("prompt_swap_error");
    // Retries every minute. Slack hears about it after 3 failures in a row (a 3CX blip stays quiet), then once per 2 hours.
    const fails = Number((await env.STATE.get("prompt:fails")) ?? 0) + 1;
    await env.STATE.put("prompt:fails", String(fails), { expirationTtl: 3600 });
    const alerted = await env.STATE.get("prompt:fail-alerted");
    if (!alerted && fails >= 3) {
      await env.STATE.put("prompt:fail-alerted", now.toISOString(), { expirationTtl: 2 * 3600 });
      const what = mode === "day" ? "back to the day version" : "to overnight mode (no transfers)";
      const { reportEvent } = await import("./health"); // lazy: health imports this module
      await reportEvent(env, `Couldn't switch the AI agent ${what}: ${String(e)}. Retrying every minute.`);
    }
    return { action: "failed", mode, detail: String(e) };
  }
}

/** An overnight emergency ticket, kept for the 8 AM reminder. */
export interface OvernightItem {
  ticketId: string;
  title: string;
  callback: string | null;
  test?: boolean;
}

export async function recordOvernight(env: Env, morning: string, item: OvernightItem): Promise<void> {
  const key = `overnight:${morning}`;
  const list: OvernightItem[] = JSON.parse((await env.STATE.get(key)) ?? "[]");
  list.push(item);
  await env.STATE.put(key, JSON.stringify(list), { expirationTtl: 7 * 86400 });
}

/**
 * When overnight ends (8 AM ET on workdays, 9 AM on Saturdays, Sundays and holidays; first run within 2 hours), post the overnight emergencies whose tickets are still open. */
export async function morningReminder(env: Env, now = new Date(), shifts: Shift[] = []): Promise<string | null> {
  const { date, minutes } = easternNow(now);
  const at = morningOff(date, shifts) ? SHIFT.dayStart : OVERNIGHT_END;
  if (minutes < at || minutes >= at + 120) return null;
  const flag = `overnight-reminded:${date}`;
  if (await env.STATE.get(flag)) return null;
  const list: OvernightItem[] = JSON.parse((await env.STATE.get(`overnight:${date}`)) ?? "[]");
  if (!list.length || !env.SLACK_WEBHOOK_URL) {
    await env.STATE.put(flag, now.toISOString(), { expirationTtl: 3 * 86400 });
    return null;
  }
  const accelo = new Accelo(env);
  const open: OvernightItem[] = [];
  for (const i of list) {
    const standing = await accelo.issueStanding(i.ticketId).catch(() => {
      reportFailure("standing_failed");
      return "unknown";
    });
    if (!["resolved", "closed"].includes(standing)) open.push(i);
  }
  await env.STATE.put(flag, now.toISOString(), { expirationTtl: 3 * 86400 });
  if (!open.length) return null;
  const url = (id: string) => `https://${env.ACCELO_DEPLOYMENT}.accelo.com/?action=view_issue&id=${id}`;
  const texts: string[] = [];
  // Real and test calls are listed separately; test calls go to the test channel when one is set.
  for (const test of [false, true]) {
    const items = open.filter((i) => !!i.test === test);
    if (!items.length) continue;
    const text = testTag(
      `<!channel> :sunrise: *Overnight emergencies to call back this morning (${items.length}):*\n` +
        items.map((i) => `• <${url(i.ticketId)}|#${i.ticketId}> ${esc(i.title)}${i.callback ? ` (callback ${esc(i.callback)})` : ""}`).join("\n") +
        "\n_The callers were told we'd call back in the morning._",
      test,
      !!env.SLACK_TEST_WEBHOOK_URL,
    );
    await postSlack(slackUrlFor(env, test), { text });
    texts.push(text);
  }
  return texts.join("\n\n") || null;
}
