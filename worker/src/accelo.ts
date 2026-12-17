import type { AcceloIssue } from "./cbsi";
import type { Env } from "./env";

export interface Affiliation {
  id: string;
  phone: string;
  mobile: string;
  email: string;
  company: { id: string; name: string };
  contact: { id: string; firstname: string; surname: string };
}

export interface Company {
  id: string;
  name: string;
  phone: string;
}

export interface NewIssue {
  title: string;
  typeId: number;
  priorityId: number;
  companyId: string;
  affiliationId: string | null;
  description: string;
}

/** The read side used by matching; an interface so tests can fake it. */
export interface AcceloDirectory {
  searchAffiliations(text: string): Promise<Affiliation[]>;
  companyAffiliations(companyId: string): Promise<Affiliation[]>;
  searchCompanies(text: string): Promise<Company[]>;
}

const AFF_FIELDS = "id,phone,mobile,email,company(id,name),contact(id,firstname,surname)";

/** Accelo API v0 client using a service application (client credentials). */
export class Accelo implements AcceloDirectory {
  constructor(private env: Env) {}

  private get base() {
    return `https://${this.env.ACCELO_DEPLOYMENT}.api.accelo.com`;
  }

  private async token(): Promise<string> {
    const cached = await this.env.STATE.get("accelo:token");
    if (cached) return cached;
    const res = await fetch(`${this.base}/oauth2/v0/token`, {
      method: "POST",
      headers: {
        authorization: `Basic ${btoa(`${this.env.ACCELO_CLIENT_ID}:${this.env.ACCELO_CLIENT_SECRET}`)}`,
        "content-type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({ grant_type: "client_credentials", scope: "read(all),write(all)" }),
    });
    if (!res.ok) throw new Error(`Accelo token: HTTP ${res.status}`);
    const body = (await res.json()) as { access_token: string; expires_in: number };
    const ttl = Math.max(60, Math.min(body.expires_in - 3600, 7 * 24 * 3600));
    await this.env.STATE.put("accelo:token", body.access_token, { expirationTtl: ttl });
    return body.access_token;
  }

  private async call<T>(method: "GET" | "POST" | "PUT", path: string, form?: Record<string, string>): Promise<T> {
    const res = await fetch(`${this.base}/api/v0/${path}`, {
      method,
      headers: {
        authorization: `Bearer ${await this.token()}`,
        accept: "application/json",
        ...(form ? { "content-type": "application/x-www-form-urlencoded" } : {}),
      },
      body: form ? new URLSearchParams(form) : undefined,
    });
    if (res.status === 401) await this.env.STATE.delete("accelo:token");
    if (!res.ok) throw new Error(`Accelo ${method} ${path.split("?")[0]}: HTTP ${res.status}`);
    const body = (await res.json()) as { response: T };
    return body.response;
  }

  searchAffiliations(text: string) {
    const q = new URLSearchParams({ _search: text, _fields: AFF_FIELDS, _limit: "50" });
    return this.call<Affiliation[]>("GET", `affiliations?${q}`).then(normalizeAffs);
  }

  companyAffiliations(companyId: string) {
    const q = new URLSearchParams({ _filters: `company(${companyId})`, _fields: AFF_FIELDS, _limit: "100" });
    return this.call<Affiliation[]>("GET", `affiliations?${q}`).then(normalizeAffs);
  }

  searchCompanies(text: string) {
    const q = new URLSearchParams({ _search: text, _fields: "id,name,phone", _filters: "standing(active)", _limit: "10" });
    return this.call<Company[]>("GET", `companies?${q}`);
  }

  /** Tickets submitted after `unixSec`, oldest first, with descriptions. Up to 500. */
  async issuesSince(unixSec: number): Promise<AcceloIssue[]> {
    const out: AcceloIssue[] = [];
    for (let page = 0; page < 5; page++) {
      const q = new URLSearchParams({
        _filters: `date_submitted_after(${Math.floor(unixSec)})`,
        _fields: "id,title,date_submitted,description",
        _order_by: "date_submitted",
        _limit: "100",
        _page: String(page),
      });
      const batch = (await this.call<AcceloIssue[]>("GET", `issues?${q}`)) ?? [];
      out.push(...batch);
      if (batch.length < 100) break;
    }
    return out;
  }

  async setIssueContact(id: string, affiliationId: string): Promise<void> {
    await this.call("PUT", `issues/${id}`, { affiliation_id: affiliationId });
  }

  async createIssue(i: NewIssue): Promise<string> {
    const form: Record<string, string> = {
      title: i.title,
      type_id: String(i.typeId),
      priority_id: String(i.priorityId),
      against_type: "company",
      against_id: i.companyId,
      description: i.description,
    };
    if (i.affiliationId) form.affiliation_id = i.affiliationId;
    const issue = await this.call<{ id: string }>("POST", "issues", form);
    return issue.id;
  }
}

/** Accelo returns nested objects or bare ids depending on _fields; make them uniform. */
function normalizeAffs(list: Affiliation[]): Affiliation[] {
  return (list ?? []).map((a) => {
    const company = a.company as unknown;
    const contact = a.contact as unknown;
    return {
      ...a,
      phone: a.phone ?? "",
      mobile: a.mobile ?? "",
      email: a.email ?? "",
      company: typeof company === "object" && company ? (company as Affiliation["company"]) : { id: String(company), name: "" },
      contact:
        typeof contact === "object" && contact
          ? (contact as Affiliation["contact"])
          : { id: String(contact), firstname: "", surname: "" },
    };
  });
}
