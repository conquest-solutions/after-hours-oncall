import { reportFailure } from "./sentry";
import type { Env } from "./env";
import { Pbx, type RingGroupInfo } from "./pbx";
import { postSlack } from "./slack";
import { shiftMembers, shifts, stretchAt, stretches, type ScheduleEntry, type Shift, type Stretch } from "./schedule";

const RING_GROUP = "8010";

const fmt = (min: number) => {
  const h = Math.floor(min / 60), m = min % 60;
  return `${h % 12 || 12}${m ? `:${String(m).padStart(2, "0")}` : ""} ${h < 12 ? "AM" : "PM"}`;
};
/** "2026-12-18" → "Fri Dec 18". */
const day = (date: string) =>
  new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" }).replace(",", "");
const span = (s: Shift & { endDate?: string }) =>
  !s.endDate || s.endDate === s.date
    ? `${fmt(s.start)}–${fmt(s.end)} ET`
    : `${day(s.date)} ${fmt(s.start)} – ${day(s.endDate)} ${fmt(s.end)} ET`;
const cap = (s: string) => s.trim().replace(/\b\w/g, (c) => c.toUpperCase());

/** The Slack text for a shift that just started. `rg` is ring group 8010 as 3CX has it now (null if unreadable). */
export function shiftStartMessage(
  s: Shift & { endDate?: string },
  rg: RingGroupInfo | null,
  rgError?: string,
  status: Record<string, string> = {},
): string {
  const want = shiftMembers(s);
  const who = (ext: string) => {
    if (ext === s.ext && s.tech) return `${cap(s.tech)} (${ext})`;
    if (ext === s.fieldExt && s.fieldTech) return `${cap(s.fieldTech)} (${ext})`;
    return ext;
  };
  const lines = [
    `:phone: *On-call started* (${span(s)}, ${s.label.trim()})`,
    `*Help desk:* ${s.tech ? `${cap(s.tech)} (${s.ext})` : "_nobody in the Hub_"}`,
    `*Field:* ${s.fieldTech ? `${cap(s.fieldTech)} (${s.fieldExt})` : "_none (Open)_"}`,
  ];
  if (!rg) {
    lines.push(`*Ring group ${RING_GROUP}:* couldn't read it from 3CX${rgError ? ` (${rgError})` : ""}.`);
  } else {
    const names = rg.Members.map((m) => `${m.Name ?? "ext"} (${m.Number})`).join(", ") || "_nobody_";
    lines.push(`*Ring group ${RING_GROUP} now rings:* ${names}`);
  }
  if (!want.length) {
    lines.push(":warning: The Hub has nobody for this shift: calls go straight to the managers queue (8006).");
    return lines.join("\n");
  }

  // What the on-call sync would do. Look-only for now: it changes nothing in 3CX.
  const plan: string[] = [];
  if (rg) {
    const has = rg.Members.map((m) => m.Number);
    const same = want.length === has.length && want.every((x) => has.includes(x));
    plan.push(same ? `Ring group ${RING_GROUP}: already correct` : `Set ring group ${RING_GROUP} to ${want.map(who).join(", ")}`);
  }
  const toSet = want.filter((x) => status[x] && status[x] !== "Available");
  const ok = want.filter((x) => status[x] === "Available");
  const unknown = want.filter((x) => !status[x]);
  if (toSet.length) plan.push(`Set to Available: ${toSet.map((x) => `${who(x)}, now ${status[x]}`).join("; ")}`);
  if (ok.length) plan.push(`Already Available: ${ok.map(who).join(", ")}`);
  if (unknown.length) plan.push(`Couldn't read status: ${unknown.map(who).join(", ")}`);
  const endAt = s.endDate && s.endDate !== s.date ? `${day(s.endDate)} ${fmt(s.end)}` : fmt(s.end);
  plan.push(`Keep them in until ${endAt}: nobody is rung overnight (the AI agent doesn't transfer 10 PM–8 AM)`);
  plan.push(
    toSet.length
      ? `At ${endAt}: put back ${toSet.map((x) => `${who(x)} → ${status[x]}`).join("; ")}`
      : `At ${endAt}: nothing to put back`,
  );
  lines.push(`*On-call sync (look-only, nothing changed in 3CX):*\n${plan.map((p) => `• ${p}`).join("\n")}`);
  return lines.join("\n");
}

/** All shifts from the saved Hub schedule. */
export async function savedShifts(env: Env): Promise<Shift[]> {
  const raw = await env.STATE.get("schedule");
  if (!raw) return [];
  const saved = JSON.parse(raw);
  // Ignore the retired sheet's copy (it has rawTabs) until the first Hub read replaces it.
  if (saved.source !== "hub") return [];
  return shifts((saved.entries ?? []) as ScheduleEntry[]);
}

export const savedStretches = async (env: Env): Promise<Stretch[]> => stretches(await savedShifts(env));

/** Once per stretch (e.g. Fri 5 PM–Sun 10 PM), when it starts (or the first run after), post who's on call to Slack. Returns the text sent. */
export async function shiftStartNotice(env: Env, now = new Date()): Promise<string | null> {
  if (!env.SLACK_WEBHOOK_URL) return null;
  const s = stretchAt(await savedStretches(env), now);
  if (!s) return null;
  const key = `shift-notice:${s.date}`;
  if (await env.STATE.get(key)) return null;
  // Claim first so overlapping runs don't post twice.
  await env.STATE.put(key, now.toISOString(), { expirationTtl: 3 * 86400 });
  let rg: RingGroupInfo | null = null;
  let err: string | undefined;
  try {
    rg = await new Pbx(env).ringGroup(RING_GROUP);
  } catch (e) {
    reportFailure("ring_group_failed");
    err = String(e);
  }
  const status = await readStatuses(env, shiftMembers(s));
  // Status before the shift, so the sync can put it back at shift end once it's switched on.
  await env.STATE.put(`shift-status:${s.date}`, JSON.stringify({ endDate: s.endDate, end: s.end, status }), { expirationTtl: 3 * 86400 });
  const text = shiftStartMessage(s, rg, err, status);
  try {
    await postSlack(env.SLACK_WEBHOOK_URL, { text });
  } catch (e) {
    await env.STATE.delete(key); // retry next minute; the health monitor reports Slack being down
    throw e;
  }
  return text;
}

/** A test post of the next shift's start message, clearly marked as a test. Doesn't affect the real notice. */
export async function shiftStartTest(env: Env, now = new Date()): Promise<string> {
  if (!env.SLACK_WEBHOOK_URL) throw new Error("SLACK_WEBHOOK_URL is not set");
  const today = new Date(now.getTime() - 5 * 3600_000).toISOString().slice(0, 10);
  const s = (await savedStretches(env)).find((x) => x.endDate >= today);
  if (!s) throw new Error("no upcoming shift in the Hub schedule");
  let rg: RingGroupInfo | null = null;
  let err: string | undefined;
  try {
    rg = await new Pbx(env).ringGroup(RING_GROUP);
  } catch (e) {
    reportFailure("ring_group_failed");
    err = String(e);
  }
  const text =
    `:test_tube: *TEST: sample message only. No shift has started.* This is what will post when the ${s.date} shift starts.\n\n` +
    shiftStartMessage(s, rg, err, await readStatuses(env, shiftMembers(s)));
  await postSlack(env.SLACK_WEBHOOK_URL, { text });
  return text;
}

async function readStatuses(env: Env, numbers: string[]): Promise<Record<string, string>> {
  try {
    return await new Pbx(env).statuses(numbers);
  } catch {
    reportFailure("statuses_failed");
    return {};
  }
}
