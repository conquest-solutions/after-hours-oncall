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

export interface NewContact {
  companyId: string;
  first: string;
  last: string;
  phone: string | null;
  email: string | null;
  comments: string;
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

  private async call<T>(method: "GET" | "POST", path: string, form?: Record<string, string>): Promise<T> {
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

  /** An issue's standing: "open", "pending", "resolved", "closed"... */
  async issueStanding(id: string): Promise<string> {
    const i = await this.call<{ standing?: string } | null>("GET", `issues/${id}?_fields=standing`);
    return i?.standing ?? "unknown";
  }

  /** Health check: the keys work and the placeholder company still exists. */
  async ping(): Promise<void> {
    const c = await this.call<{ id: string } | null>("GET", `companies/${this.env.ACCELO_PLACEHOLDER_COMPANY_ID}?_fields=id`);
    if (!c?.id) throw new Error(`placeholder company ${this.env.ACCELO_PLACEHOLDER_COMPANY_ID} not found`);
  }

  /** Adds a person as a new contact at a company; Accelo makes their affiliation with it. Returns that affiliation id. */
  async createContact(c: NewContact): Promise<string> {
    const form: Record<string, string> = { company_id: c.companyId, firstname: c.first, surname: c.last, comments: c.comments };
    if (c.phone) form.phone = c.phone;
    if (c.email) form.email = c.email;
    const made = await this.call<{ id: string; default_affiliation?: string | { id: string } }>(
      "POST",
      "contacts?_fields=id,default_affiliation",
      form,
    );
    const d = made.default_affiliation;
    const aff = typeof d === "object" && d ? d.id : d;
    if (aff && aff !== "0") return String(aff);
    const q = new URLSearchParams({ _filters: `contact(${made.id}),company(${c.companyId})`, _fields: "id", _limit: "1" });
    const list = await this.call<{ id: string }[]>("GET", `affiliations?${q}`);
    if (!list?.[0]?.id) throw new Error(`contact ${made.id} created but no affiliation found`);
    return list[0].id;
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
