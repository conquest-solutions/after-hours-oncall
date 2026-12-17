import { reportFailure } from "./sentry";
import type { Env } from "./env";
import { addDays, FIELD_EXT, TECH_EXT, type ScheduleEntry } from "./schedule";

/**
 * Conquest Hub on-call schedule (https://hub.csatlanta.com/field/on-call): the only schedule source.
 * The Worker reads it every 10 minutes and saves it in KV "schedule"; everything else reads that.
 * If a read fails, the last good copy stays in use and the "hub" health check goes red after 2 hours.
 */
export const HUB_ONCALL_URL = "https://api.hub.csatlanta.com/api/v1/field-service/schedule/on-call";

/** The Hub needs from/to (YYYY-MM-DD, from first), at most 400 days apart: a week back through ~13 months ahead. */
export function hubRangeUrl(now: Date): string {
  const day = (n: number) => new Date(now.getTime() + n * 86_400_000).toISOString().slice(0, 10);
  return `${HUB_ONCALL_URL}?from=${day(-7)}&to=${day(390)}`;
}

export interface HubShift {
  id?: string;
  label?: string;
  startDate: string;
  endDate: string;
  origin?: string;
  people: { name: string; userId?: string }[];
}

export interface SavedSchedule {
  receivedAt: string;
  source: "hub";
  entries: ScheduleEntry[];
  warnings: string[];
}

export interface HubProbe {
  at: string;
  status: number;
  error?: string;
}

/** A Hub person → help desk or field extension, by first name ("Joe W…" → "joe w"). */
export function personExt(name: string): { role: "helpdesk" | "field"; ext: string } | null {
  const words = name.trim().toLowerCase().split(/\s+/);
  const first = words[0] ?? "";
  const initial = words[1] ? `${first} ${words[1][0]}` : first;
  const hd = TECH_EXT[initial] ?? (first === "joe" ? undefined : TECH_EXT[first]);
  if (hd) return { role: "helpdesk", ext: hd };
  const f = FIELD_EXT[first];
  if (f) return { role: "field", ext: f };
  return null;
}

const isDate = (s: unknown): s is string => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s);

/** Hub shifts → schedule entries (one per shift), with warnings for anything that can't be placed. */
export function hubEntries(shifts: HubShift[]): { entries: ScheduleEntry[]; warnings: string[] } {
  const entries: ScheduleEntry[] = [];
  const warnings: string[] = [];
  for (const sh of shifts) {
    const label = sh.label?.trim() || "On-call";
    const where = `${label} ${sh.startDate}`;
    if (!isDate(sh.startDate) || !isDate(sh.endDate) || sh.endDate < sh.startDate) {
      warnings.push(`${where}: couldn't read the dates`);
      continue;
    }
    const dates: string[] = [];
    for (let d = sh.startDate; d <= sh.endDate && dates.length < 10; d = addDays(d, 1)) dates.push(d);
    let tech: string | null = null, ext: string | null = null, fieldTech: string | null = null, fieldExt: string | null = null;
    for (const p of sh.people ?? []) {
      const who = personExt(p.name);
      if (!who) {
        warnings.push(`${where}: no extension known for "${p.name}"`);
      } else if (who.role === "helpdesk") {
        if (ext) warnings.push(`${where}: two help desk techs (${tech}, ${p.name}); using ${tech}`);
        else [tech, ext] = [p.name, who.ext];
      } else {
        if (fieldExt) warnings.push(`${where}: two field techs (${fieldTech}, ${p.name}); using ${fieldTech}`);
        else [fieldTech, fieldExt] = [p.name, who.ext];
      }
    }
    entries.push({ label, dates, tech, ext, fieldTech, fieldExt });
  }
  return { entries, warnings };
}

/** Read the Hub and save the schedule. A failed read keeps the last good copy. */
export async function syncHub(env: Env, now = new Date()): Promise<HubProbe | null> {
  if (!env.HUB_API_KEY) return null;
  let probe: HubProbe;
  try {
    const res = await fetch(hubRangeUrl(now), { headers: { "X-API-Key": env.HUB_API_KEY, accept: "application/json" } });
    const body = await res.text();
    probe = { at: now.toISOString(), status: res.status };
    if (!res.ok) {
      probe.error = body.slice(0, 300);
    } else {
      const json = JSON.parse(body) as { shifts?: HubShift[] };
      if (!Array.isArray(json.shifts)) throw new Error("Hub reply has no shifts list");
      const { entries, warnings } = hubEntries(json.shifts);
      const saved: SavedSchedule = { receivedAt: now.toISOString(), source: "hub", entries, warnings };
      await env.STATE.put("schedule", JSON.stringify(saved));
    }
  } catch (e) {
    probe = { at: now.toISOString(), status: 0, error: String(e) };
  }
  if (probe.error !== undefined) reportFailure("hub_sync_error");
  await env.STATE.put("hub:probe", JSON.stringify(probe));
  return probe;
}
