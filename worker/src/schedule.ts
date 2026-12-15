/**
 * The on-call schedule from the Google Sheet (one tab per year, e.g. "2026").
 * The sheet pushes its tabs to POST /schedule (Apps Script); the Worker never reads Google itself.
 *
 * Layout: column A is a label ("Jan 3-4", "Memorial Day - May 25", "Thanksgiving - Nov 26-27").
 * Row 1 has the names: the field techs, a blank column, then the help desk techs. An "x" in each group marks
 * who's on call for that row. Both are rung (ring group 8010). "Open" in the field group means no field tech.
 */

/** Field tech column names (left-hand group) → 3CX extension. "Open" = no field tech that row. */
export const FIELD_EXT: Record<string, string | null> = {
  peter: "1007",
  open: null,
  armondo: "1002", // Armando Lopez; spelled "Armondo" on the sheet, starts 2027
  armando: "1002",
  jeremiah: "1004",
  lou: "1005",
  julian: "1010",
  brandon: "1012",
};

/** Help desk tech column names (right-hand group) → 3CX extension. Matched case-insensitively on the first word. */
export const TECH_EXT: Record<string, string> = {
  "joe w": "3002",
  tim: "3003",
  charles: "3004",
  patrick: "3006",
  tom: "3001",
  dylan: "3007",
};

export const SHIFT = {
  /** Saturday, Sunday and holidays. */
  dayStart: 8 * 60,
  /** Friday evening before a weekend row. */
  fridayStart: 17 * 60,
  end: 22 * 60,
};

export interface ScheduleEntry {
  label: string;
  dates: string[]; // YYYY-MM-DD, the days the row covers
  tech: string | null; // help desk tech (column name)
  ext: string | null;
  fieldTech: string | null; // field tech (column name); null when "Open" or unmarked
  fieldExt: string | null;
}

export interface ParsedSchedule {
  entries: ScheduleEntry[];
  warnings: string[];
}

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
};
const MONTH_RE = "(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\\.?";

const pad = (n: number) => String(n).padStart(2, "0");
const ymd = (y: number, m: number, d: number) => `${y}-${pad(m)}-${pad(d)}`;

/** "Jan 31-Feb 1" → ["2026-01-31", "2026-02-01"]; "New Years Day" → ["2026-01-01"]. */
export function labelDates(label: string, year: number): string[] {
  const s = label.toLowerCase();
  if (/new\s*year/.test(s) && !new RegExp(MONTH_RE).test(s)) return [ymd(year, 1, 1)];
  const m = new RegExp(`${MONTH_RE}\\s*(\\d{1,2})(?:\\s*-\\s*(?:${MONTH_RE}\\s*)?(\\d{1,2}))?`).exec(s);
  if (!m) return [];
  const m1 = MONTHS[m[1]];
  const d1 = Number(m[2]);
  const m2 = m[3] ? MONTHS[m[3]] : m1;
  const d2 = m[4] ? Number(m[4]) : d1;
  const out: string[] = [];
  const start = Date.UTC(year, m1 - 1, d1);
  const end = Date.UTC(year, m2 - 1, d2);
  if (end < start || end - start > 6 * 86_400_000) return [];
  for (let t = start; t <= end; t += 86_400_000) {
    const d = new Date(t);
    out.push(ymd(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate()));
  }
  return out;
}

const isX = (v: unknown) => typeof v === "string" && v.trim().toLowerCase() === "x";

export function parseTab(name: string, values: unknown[][]): ParsedSchedule {
  const warnings: string[] = [];
  const year = Number((/\d{4}/.exec(name) ?? [])[0]);
  if (!year) return { entries: [], warnings: [`tab "${name}": no year in the tab name`] };
  const header = (values[0] ?? []).map((v) => String(v ?? "").trim());
  // The tech group starts after the first blank header cell past column A.
  const blank = header.findIndex((h, i) => i > 0 && h === "");
  const fieldCols: { col: number; name: string; ext: string | null; open: boolean }[] = [];
  for (let i = 1; i < (blank > 0 ? blank : 1); i++) {
    if (!header[i]) continue;
    const key = header[i].toLowerCase().split(/\s+/)[0];
    const known = key in FIELD_EXT;
    fieldCols.push({ col: i, name: header[i], ext: known ? FIELD_EXT[key] : null, open: key === "open" });
    if (!known) warnings.push(`tab "${name}": no extension known for field tech "${header[i]}"`);
  }
  const techCols: { col: number; name: string; ext: string | null }[] = [];
  for (let i = blank > 0 ? blank + 1 : 1; i < header.length; i++) {
    if (!header[i]) continue;
    const key = header[i].toLowerCase();
    const ext = TECH_EXT[key] ?? TECH_EXT[key.split(/\s+/)[0]] ?? null;
    techCols.push({ col: i, name: header[i], ext });
    if (!ext) warnings.push(`tab "${name}": no extension known for "${header[i]}"`);
  }
  if (blank <= 0) warnings.push(`tab "${name}": couldn't find the blank column before the tech group`);

  const entries: ScheduleEntry[] = [];
  for (const row of values.slice(1)) {
    const label = String(row?.[0] ?? "").trim();
    if (!label) continue;
    const dates = labelDates(label, year);
    if (!dates.length) {
      warnings.push(`"${label}": couldn't read the dates`);
      continue;
    }
    const marked = techCols.filter((c) => isX(row[c.col]));
    if (marked.length > 1) warnings.push(`"${label}": more than one tech marked (${marked.map((c) => c.name).join(", ")}); using ${marked[0].name}`);
    if (!marked.length) warnings.push(`"${label}": no tech marked`);
    const t = marked[0] ?? null;
    const fieldMarked = fieldCols.filter((c) => isX(row[c.col]));
    if (fieldMarked.length > 1) warnings.push(`"${label}": more than one field tech marked (${fieldMarked.map((c) => c.name).join(", ")}); using ${fieldMarked[0].name}`);
    if (!fieldMarked.length) warnings.push(`"${label}": no field tech marked`);
    const f = fieldMarked[0] && !fieldMarked[0].open ? fieldMarked[0] : null;
    entries.push({ label, dates, tech: t?.name ?? null, ext: t?.ext ?? null, fieldTech: f?.name ?? null, fieldExt: f?.ext ?? null });
  }
  return { entries, warnings };
}

/** Day of week (0 = Sunday) for a YYYY-MM-DD date. */
const dow = (date: string) => new Date(`${date}T12:00:00Z`).getUTCDay();
const addDays = (date: string, n: number) => {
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
 * Every shift the schedule implies: each date in a row is 8 AM–10 PM; the Friday before a row that starts on
 * a Saturday is 5–10 PM with that row's tech. A date listed in its own row (a holiday) wins over a derived Friday.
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

/** Weekend days (Sat/Sun) in the year that no row covers: gaps to fill in the sheet. */
export function uncoveredWeekends(all: Shift[], year: number): string[] {
  const covered = new Set(all.map((s) => s.date));
  const out: string[] = [];
  for (let t = Date.UTC(year, 0, 1); t < Date.UTC(year + 1, 0, 1); t += 86_400_000) {
    const d = new Date(t);
    if (d.getUTCDay() !== 6) continue;
    const date = d.toISOString().slice(0, 10);
    if (!covered.has(date)) out.push(date);
  }
  return out;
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
