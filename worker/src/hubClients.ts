import { reportFailure } from "./sentry";
import type { Env } from "./env";

/**
 * Conquest Hub client matching registry (GET /api/v1/matching/companies): ~180 managed clients, each with every
 * name it goes by across Accelo, IT Glue, NinjaOne, Slack, UniFi, M365 and the Hub, and its Accelo company id.
 * A caller says "Three Alliance" or "Continuum"; Accelo's own search only knows "CBRE - Three Alliance Center".
 * The list is cached in KV for 6 hours; a failed read keeps the last good copy.
 */
export const HUB_MATCHING_URL = "https://api.hub.csatlanta.com/api/v1/matching/companies";
const KV_KEY = "hub:clients";
const MAX_AGE_MS = 6 * 3600_000;

export interface HubClient {
  name: string; // Hub canonical name
  accelo: { id: string; name: string }[]; // usually one Accelo company
  names: string[]; // every alias, cleaned
}

interface RawAlias { system_name?: string; alias?: string; system_entity_id?: string | null }
interface RawCompany { canonical_name?: string; aliases?: RawAlias[] }

/** Aliases that say nothing about the client. */
const JUNK = new Set(["default", "main", "main office", "office", "site"]);

export function toClients(raw: { companies?: RawCompany[] }): HubClient[] {
  const out: HubClient[] = [];
  for (const c of raw.companies ?? []) {
    const accelo = (c.aliases ?? [])
      .filter((a) => a.system_name === "accelo" && a.system_entity_id && /^\d+$/.test(a.system_entity_id))
      .map((a) => ({ id: String(a.system_entity_id), name: a.alias ?? "" }));
    if (!accelo.length) continue;
    const names = new Set<string>();
    for (const n of [c.canonical_name, ...(c.aliases ?? []).map((a) => a.alias)]) {
      if (!n) continue;
      // Slack channel names use - and _ for spaces; netmon adds " / Site".
      const clean = n.replace(/[_]/g, " ").replace(/\s\/\s.*$/, "").trim();
      if (clean && !JUNK.has(clean.toLowerCase())) names.add(clean);
    }
    out.push({ name: c.canonical_name ?? accelo[0].name, accelo, names: [...names] });
  }
  return out;
}

/** The cached client list, refreshed from the Hub when older than 6 hours. Empty if the Hub was never reachable. */
export async function hubClients(env: Env, now = new Date()): Promise<HubClient[]> {
  const saved = await env.STATE.get<{ at: string; clients: HubClient[] }>(KV_KEY, "json");
  if (saved && now.getTime() - Date.parse(saved.at) < MAX_AGE_MS) return saved.clients;
  if (!env.HUB_API_KEY) return saved?.clients ?? [];
  try {
    const res = await fetch(HUB_MATCHING_URL, { headers: { "X-API-Key": env.HUB_API_KEY, accept: "application/json" } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const clients = toClients(await res.json());
    if (!clients.length) throw new Error("no clients");
    await env.STATE.put(KV_KEY, JSON.stringify({ at: now.toISOString(), clients }));
    return clients;
  } catch (e) {
    reportFailure("hub_clients_failed");
    console.log(`hub clients: ${(e as Error).message}; using ${saved ? "the last copy" : "nothing"}`);
    return saved?.clients ?? [];
  }
}

// ---- fuzzy name scoring ---------------------------------------------------------------------------------

const NUM_WORDS: Record<string, string> = {
  one: "1", two: "2", three: "3", four: "4", five: "5", six: "6", seven: "7", eight: "8", nine: "9", ten: "10",
  first: "1", second: "2", third: "3",
};
const STOP = new Set([
  "the", "inc", "llc", "lp", "llp", "co", "company", "corp", "corporation", "group", "of", "and", "ltd", "pc",
  "pllc", "pa", "dba", "services", "service", "hoa", "assn", "association",
]);

export function tokens(s: string): string[] {
  return s
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[’']/g, "")
    .split(/[^a-z0-9]+/)
    .map((t) => NUM_WORDS[t] ?? t)
    .filter((t) => t && !STOP.has(t));
}

/** Jaro-Winkler similarity, 0..1 (handles "Peachtree"/"Peach Tree" after joining, "Steven"/"Stephen" style typos). */
export function jaroWinkler(a: string, b: string): number {
  if (a === b) return 1;
  if (!a.length || !b.length) return 0;
  const range = Math.max(0, Math.floor(Math.max(a.length, b.length) / 2) - 1);
  const am = new Array(a.length).fill(false);
  const bm = new Array(b.length).fill(false);
  let m = 0;
  for (let i = 0; i < a.length; i++) {
    for (let j = Math.max(0, i - range); j < Math.min(b.length, i + range + 1); j++) {
      if (!bm[j] && a[i] === b[j]) { am[i] = bm[j] = true; m++; break; }
    }
  }
  if (!m) return 0;
  let t = 0;
  for (let i = 0, k = 0; i < a.length; i++) {
    if (!am[i]) continue;
    while (!bm[k]) k++;
    if (a[i] !== b[k]) t++;
    k++;
  }
  const jaro = (m / a.length + m / b.length + (m - t / 2) / m) / 3;
  let p = 0;
  while (p < 4 && a[p] === b[p]) p++;
  return jaro + p * 0.1 * (1 - jaro);
}

const isNum = (t: string) => /^\d+$/.test(t);

/** How well a spoken company name fits one alias, 0..1. Street numbers must agree ("1100" never matches "2500"). */
export function nameScore(spoken: string, alias: string): number {
  const s = tokens(spoken);
  const a = tokens(alias);
  if (!s.length || !a.length) return 0;
  const sn = s.filter(isNum);
  const an = a.filter(isNum);
  if (sn.length && an.length && !sn.some((n) => an.includes(n))) return 0;
  // The caller gave a street number the alias doesn't have ("1280 West" vs "Westside"): weak at best.
  // The alias has a street number the caller didn't say ("Elm" vs "2500 Elm"): possible, never certain.
  const cap = sn.length && !an.length ? 0.65 : an.length && !sn.length ? 0.8 : 1;
  if (s.join("") === a.join("")) return cap; // "Peach Tree" = "Peachtree"
  // Each spoken word finds its best alias word; the score is the average over the longer side,
  // so "Bliss" against "Bliss Products" scores lower than an exact hit but still well.
  const words = s.filter((t) => !isNum(t));
  const aw = a.filter((t) => !isNum(t));
  if (!words.length || !aw.length) return sn.length && an.length ? 0.5 : 0;
  let sum = 0;
  for (const w of words) {
    let best = 0;
    for (const x of aw) {
      const close = w.length >= 4 && x.length >= 4 && Math.min(w.length, x.length) / Math.max(w.length, x.length) >= 0.75;
      best = Math.max(best, w === x ? 1 : close ? jaroWinkler(w, x) : 0);
    }
    sum += best >= 0.88 ? best : 0;
  }
  const cover = sum / words.length; // how much of what the caller said is in the alias
  const extra = words.length / Math.max(words.length, aw.length); // penalty for alias words never said
  return Math.min(cap, cover * (0.75 + 0.25 * extra));
}

export interface HubCandidate {
  client: HubClient;
  score: number;
  alias: string;
  /** Every word the caller said is in this client's best alias. */
  full: boolean;
}

/** Every spoken word (numbers included) appears in the alias. */
function hasAll(spoken: string, alias: string): boolean {
  const a = tokens(alias);
  return tokens(spoken).every((w) => a.includes(w));
}

/** Clients ranked by their best alias for the spoken company name (score ≥ 0.6), best first. */
export function rankClients(spoken: string, clients: HubClient[]): HubCandidate[] {
  const out: HubCandidate[] = [];
  for (const client of clients) {
    let best = { score: 0, alias: "" };
    for (const n of client.names) {
      const sc = nameScore(spoken, n);
      if (sc > best.score) best = { score: sc, alias: n };
    }
    if (best.score >= 0.6) out.push({ client, ...best, full: client.names.some((n) => hasAll(spoken, n)) });
  }
  return out.sort((x, y) => y.score - x.score);
}

/** A single clear winner: strong and well ahead of the runner-up, or fairly strong with no runner-up at all. */
export function confidentClient(ranked: HubCandidate[]): HubCandidate | null {
  const [top, next] = ranked;
  if (!top) return null;
  // Two clients both carry every word the caller said ("Playcore" is on every Playcore brand): can't pick.
  if (ranked.filter((r) => r.full).length >= 2) return null;
  if (!next) return top.score >= 0.75 ? top : null;
  return top.score >= 0.85 && top.score - next.score >= 0.1 ? top : null;
}
