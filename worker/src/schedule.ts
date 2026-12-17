/**
 * The on-call schedule. It comes from the Conquest Hub (see hub.ts); the Google Sheet is retired.
 * Each Hub shift lists two people: the help desk tech and the field tech. Both are rung (ring group 8010).
 * Who is which comes from the extension maps below (help desk 3xxx, field 1xxx), matched on first name.
 */

/** Field techs (first name, lower case) → 3CX extension. */
export const FIELD_EXT: Record<string, string | null> = {
  peter: "1007",
  armando: "1002", // Armando Lopez, starts 2027
  jeremiah: "1004",
  lou: "1005",
  julian: "1010",
  brandon: "1012",
};

/** Help desk techs (first name, lower case; "joe w" for Joe W) → 3CX extension. */
export const TECH_EXT: Record<string, string> = {
  "joe w": "3002",
  tim: "3003",
  charles: "3004",
  patrick: "3006",
  tom: "3001",
  thomas: "3001", // Thomas Rowlinson in the Hub
  dylan: "3007",
};

export const SHIFT = {
  /** Saturday, Sunday and holidays (published hours: weekends 9 AM–9 PM, evenings until 9 PM; 2026-12-17). */
  dayStart: 9 * 60,
  /** Friday evening before a weekend row. */
  fridayStart: 17 * 60,
  end: 21 * 60,
};

export interface ScheduleEntry {
  label: string;
  dates: string[]; // YYYY-MM-DD, the days the row covers
  tech: string | null; // help desk tech (name)
  ext: string | null;
  fieldTech: string | null; // field tech (name); null when none
  fieldExt: string | null;
}

/** Day of week (0 = Sunday) for a YYYY-MM-DD date. */
const dow = (date: string) => new Date(`${date}T12:00:00Z`).getUTCDay();
export const addDays = (date: string, n: number) => {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

export interface Shift {
  date: string;
  start: number; // minutes after midnight, Eastern
  end: number;
  ext: string | null;
  tech: string | null;
  fieldExt: string | null;
  fieldTech: string | null;
  label: string;
}

/** Extensions to put in ring group 8010 for a shift: the help desk tech and the field tech. */
export const shiftMembers = (s: Shift): string[] => [s.ext, s.fieldExt].filter((x): x is string => !!x);

/**
 * Every shift the schedule implies: each date in a row is 9 AM–9 PM; the Friday before a row that starts on
 * a Saturday is 5–9 PM with that row's tech. A date listed in its own row (a holiday) wins over a derived Friday.
 */
export function shifts(entries: ScheduleEntry[]): Shift[] {
  const byDate = new Map<string, Shift>();
  for (const e of entries) {
    for (const date of e.dates) {
      byDate.set(date, { date, start: SHIFT.dayStart, end: SHIFT.end, ext: e.ext, tech: e.tech, fieldExt: e.fieldExt, fieldTech: e.fieldTech, label: e.label });
    }
  }
  for (const e of entries) {
    if (!e.dates.length || dow(e.dates[0]) !== 6) continue;
    const fri = addDays(e.dates[0], -1);
    if (!byDate.has(fri)) {
      byDate.set(fri, { date: fri, start: SHIFT.fridayStart, end: SHIFT.end, ext: e.ext, tech: e.tech, fieldExt: e.fieldExt, fieldTech: e.fieldTech, label: e.label });
    }
  }
  return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
}

/** The current time in Eastern: date and minutes after midnight. */
export function easternNow(now: Date): { date: string; minutes: number } {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", hourCycle: "h23",
    }).formatToParts(now).map((p) => [p.type, p.value]),
  );
  return { date: `${parts.year}-${parts.month}-${parts.day}`, minutes: Number(parts.hour) * 60 + Number(parts.minute) };
}

/** The shift in progress at `now`, if any. */
export function shiftAt(all: Shift[], now: Date): Shift | null {
  const { date, minutes } = easternNow(now);
  return all.find((s) => s.date === date && minutes >= s.start && minutes < s.end) ?? null;
}

/** Back-to-back on-call days with the same two techs (Fri evening + weekend, a holiday next to a weekend). */
export interface Stretch extends Shift {
  /** Last day of the stretch; `date`/`start` are the first day's, `end` is the last day's. */
  endDate: string;
}

/**
 * Group shifts into stretches: consecutive dates with the same help desk and field tech. The techs stay in
 * ring group 8010 (and Available) for the whole stretch; overnight, the AI agent doesn't transfer, so nobody is rung.
 */
export function stretches(all: Shift[]): Stretch[] {
  const out: Stretch[] = [];
  for (const s of [...all].sort((a, b) => a.date.localeCompare(b.date))) {
    const last = out[out.length - 1];
    if (last && addDays(last.endDate, 1) === s.date && last.ext === s.ext && last.fieldExt === s.fieldExt) {
      last.endDate = s.date;
      last.end = s.end;
      if (!last.label.includes(s.label.trim())) last.label = `${last.label.trim()} + ${s.label.trim()}`;
    } else {
      out.push({ ...s, label: s.label.trim(), endDate: s.date });
    }
  }
  return out;
}

/** The stretch in progress at `now` (from its first day's start to its last day's end, nights included). */
export function stretchAt(all: Stretch[], now: Date): Stretch | null {
  const { date, minutes } = easternNow(now);
  const after = (d: string, m: number) => date > d || (date === d && minutes >= m);
  return all.find((s) => after(s.date, s.start) && !after(s.endDate, s.end)) ?? null;
}
