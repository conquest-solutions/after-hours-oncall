import type { AcceloDirectory, Affiliation } from "./accelo";
import { dashedTail, last10, samePhone } from "./phone";

export type MatchMethod = "phone" | "email" | "company+name" | "company" | "placeholder";

export interface Match {
  method: MatchMethod;
  companyId: string;
  companyName: string;
  affiliationId: string | null;
  contactName: string | null;
  /** The matched Accelo contact's own phone and email (from the affiliation). */
  contactPhone?: string | null;
  contactEmail?: string | null;
}

export interface Caller {
  callbackNumber: string | null;
  email: string | null;
  name: string | null;
  company: string | null;
}

const norm = (s: string | null | undefined) => (s ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");

function nameMatches(a: Affiliation, name: string | null): boolean {
  if (!name) return false;
  const parts = name.toLowerCase().split(/\s+/).map(norm).filter(Boolean);
  const first = norm(a.contact.firstname);
  const last = norm(a.contact.surname);
  if (parts.length === 0 || !first) return false;
  if (parts.length === 1) return parts[0] === first;
  // Same last name, and the first name matches or sounds alike in its first 3 letters (Steven / Stephen).
  const said = parts[0];
  const firstOk = said === first || (said.length >= 3 && first.length >= 3 && said.slice(0, 3) === first.slice(0, 3));
  return firstOk && (!last || parts[parts.length - 1] === last);
}

const toMatch = (method: MatchMethod, a: Affiliation): Match => ({
  method,
  companyId: a.company.id,
  companyName: a.company.name,
  affiliationId: a.id,
  contactName: `${a.contact.firstname} ${a.contact.surname}`.trim() || null,
  contactPhone: a.phone || a.mobile || null,
  contactEmail: a.email || null,
});

/** Several people share a main line: narrow by email, then name; else company only. */
function pickAmong(method: MatchMethod, cands: Affiliation[], c: Caller): Match | null {
  if (cands.length === 1) return toMatch(method, cands[0]);
  const byEmail = cands.find((a) => c.email && norm(a.email) === norm(c.email));
  if (byEmail) return toMatch(method, byEmail);
  const byName = cands.filter((a) => nameMatches(a, c.name));
  if (byName.length === 1) return toMatch(method, byName[0]);
  const companies = new Set(cands.map((a) => a.company.id));
  if (companies.size === 1) {
    return { method: "company", companyId: cands[0].company.id, companyName: cands[0].company.name, affiliationId: null, contactName: null };
  }
  return null;
}

async function byPhone(dir: AcceloDirectory, number: string | null, c: Caller): Promise<Match | null> {
  const ten = last10(number);
  if (ten.length !== 10) return null;
  const seen = new Map<string, Affiliation>();
  for (const q of [ten, dashedTail(number), ten.slice(3)]) {
    for (const a of await dir.searchAffiliations(q)) {
      if (samePhone(a.phone, ten) || samePhone(a.mobile, ten)) seen.set(a.id, a);
    }
    if (seen.size) break;
  }
  return pickAmong("phone", [...seen.values()], c);
}

/**
 * Match order (docs/design.md): spoken callback number -> email ->
 * company + name -> company only -> placeholder company.
 */
export async function matchCaller(
  dir: AcceloDirectory,
  c: Caller,
  placeholder: { companyId: string; affiliationId: string },
): Promise<Match> {
  // Only what the caller said on the call is used: never the caller ID / inbound number.
  if (c.callbackNumber) {
    const viaCallback = await byPhone(dir, c.callbackNumber, c);
    if (viaCallback) return viaCallback;
  }

  if (c.email && c.email.includes("@")) {
    const hits = (await dir.searchAffiliations(c.email)).filter((a) => norm(a.email) === norm(c.email));
    const m = pickAmong("email", hits, c);
    if (m) return m;
  }

  if (c.company) {
    const companies = await dir.searchCompanies(c.company);
    const exact = companies.filter((co) => norm(co.name) === norm(c.company));
    const pool = exact.length ? exact : companies.slice(0, 1);
    for (const co of pool) {
      const people = (await dir.companyAffiliations(co.id)).filter((a) => nameMatches(a, c.name));
      if (people.length === 1) return toMatch("company+name", people[0]);
    }
    // Company-only needs an exact name match: a fuzzy hit could file the ticket under the wrong client.
    if (exact.length === 1) {
      return { method: "company", companyId: exact[0].id, companyName: exact[0].name, affiliationId: null, contactName: null };
    }
  }

  return {
    method: "placeholder",
    companyId: placeholder.companyId,
    companyName: "After-Hours – Unmatched Caller",
    affiliationId: placeholder.affiliationId || null,
    contactName: null,
  };
}
