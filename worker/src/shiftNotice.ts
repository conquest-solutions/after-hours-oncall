import type { Env } from "./env";
import { Pbx, type RingGroupInfo } from "./pbx";
import { postSlack } from "./slack";
import { parseTab, shiftAt, shiftMembers, shifts, type ScheduleEntry, type Shift } from "./schedule";

const RING_GROUP = "8010";

const fmt = (min: number) => {
  const h = Math.floor(min / 60), m = min % 60;
  return `${h % 12 || 12}${m ? `:${String(m).padStart(2, "0")}` : ""} ${h < 12 ? "AM" : "PM"}`;
};
const cap = (s: string) => s.trim().replace(/\b\w/g, (c) => c.toUpperCase());

/** The Slack text for a shift that just started. `rg` is ring group 8010 as 3CX has it now (null if unreadable). */
export function shiftStartMessage(s: Shift, rg: RingGroupInfo | null, rgError?: string): string {
  const want = shiftMembers(s);
  const lines = [
    `:phone: *On-call shift started* (${fmt(s.start)}–${fmt(s.end)} ET, ${s.label.trim()})`,
    `*Help desk:* ${s.tech ? `${cap(s.tech)} (${s.ext})` : "_nobody on the sheet_"}`,
    `*Field:* ${s.fieldTech ? `${cap(s.fieldTech)} (${s.fieldExt})` : "_none (Open)_"}`,
  ];
  if (!rg) {
    lines.push(`*Ring group ${RING_GROUP}:* couldn't read it from 3CX${rgError ? ` (${rgError})` : ""}.`);
    return lines.join("\n");
  }
  const has = rg.Members.map((m) => m.Number);
  const names = rg.Members.map((m) => `${m.Name ?? "ext"} (${m.Number})`).join(", ") || "_nobody_";
  lines.push(`*Ring group ${RING_GROUP} now rings:* ${names}`);
  const missing = want.filter((x) => !has.includes(x));
  const extra = has.filter((x) => !want.includes(x));
  if (missing.length || extra.length) {
    lines.push(
      `:warning: Ring group doesn't match the schedule` +
        (missing.length ? `; missing ${missing.join(", ")}` : "") +
        (extra.length ? `; not on shift: ${extra.join(", ")}` : "") +
        ".",
    );
  }
  if (!want.length) lines.push(":warning: The sheet has nobody for this shift: calls go straight to the managers queue (8006).");
  return lines.join("\n");
}

/** Today's shifts from the saved sheet, re-parsed so parser fixes apply at once. */
export async function savedShifts(env: Env): Promise<Shift[]> {
  const raw = await env.STATE.get("schedule");
  if (!raw) return [];
  const saved = JSON.parse(raw);
  let entries: ScheduleEntry[] = saved.entries ?? [];
  if (saved.rawTabs) {
    entries = [];
    for (const t of saved.rawTabs as { name: string; values: unknown[][] }[]) entries.push(...parseTab(t.name, t.values).entries);
  }
  return shifts(entries);
}

/** Once per shift, when it starts (or the first run after), post who's on call to Slack. Returns the text sent. */
export async function shiftStartNotice(env: Env, now = new Date()): Promise<string | null> {
  if (!env.SLACK_WEBHOOK_URL) return null;
  const s = shiftAt(await savedShifts(env), now);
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
    err = String(e);
  }
  const text = shiftStartMessage(s, rg, err);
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
  const s = (await savedShifts(env)).find((x) => x.date >= today);
  if (!s) throw new Error("no upcoming shift on the sheet");
  let rg: RingGroupInfo | null = null;
  let err: string | undefined;
  try {
    rg = await new Pbx(env).ringGroup(RING_GROUP);
  } catch (e) {
    err = String(e);
  }
  const text =
    `:test_tube: *TEST: sample message only. No shift has started.* This is what will post when the ${s.date} shift starts.\n\n` +
    shiftStartMessage(s, rg, err);
  await postSlack(env.SLACK_WEBHOOK_URL, { text });
  return text;
}
