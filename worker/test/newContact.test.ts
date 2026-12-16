import { afterEach, describe, expect, it, vi } from "vitest";
import { Accelo } from "../src/accelo";
import type { Env } from "../src/env";
import { splitName, type Match } from "../src/match";
import { contactNote } from "../src/ticket";

const hub: Match = { method: "hub", companyId: "16105", companyName: "CBRE - 3 Alliance", affiliationId: null, contactName: null };

describe("splitName", () => {
  it("splits and capitalizes", () => {
    expect(splitName("joe morrison")).toEqual({ first: "Joe", last: "Morrison" });
    expect(splitName("Hank")).toEqual({ first: "Hank", last: "" });
    expect(splitName("Mary Jo Van Dyke")).toEqual({ first: "Mary", last: "Jo Van Dyke" });
    expect(splitName("Joe Morrison,")).toEqual({ first: "Joe", last: "Morrison" });
  });
  it("rejects things that aren't a name", () => {
    expect(splitName(null)).toBeNull();
    expect(splitName("")).toBeNull();
    expect(splitName("unknown")).toBeNull();
    expect(splitName("not given")).toBeNull();
    expect(splitName("this is the guy from the front desk")).toBeNull();
  });
});

describe("contactNote", () => {
  it("flags a new contact for a duplicate check", () => {
    const n = contactNote({ ...hub, affiliationId: "9", contactName: "Joe Morrison", newContact: "created" });
    expect(n.join(" ")).toContain("Joe Morrison wasn't in Accelo");
    expect(n.join(" ")).not.toContain("requester not matched");
  });
  it("explains test calls and failures", () => {
    expect(contactNote({ ...hub, newContact: "test" }).join(" ")).toContain("Test call: no contact was created");
    expect(contactNote({ ...hub, newContact: "failed" }).join(" ")).toContain("default contact");
    expect(contactNote({ ...hub, method: "phone", affiliationId: "1", contactName: "X" })).toEqual([]);
  });
});

describe("Accelo.createContact", () => {
  afterEach(() => vi.unstubAllGlobals());
  const env = { ACCELO_DEPLOYMENT: "x", STATE: { get: async () => "tok", put: async () => {}, delete: async () => {} } } as unknown as Env;

  it("posts the contact to the company and returns its affiliation", async () => {
    const calls: { url: string; body: string }[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      calls.push({ url, body: String(init.body ?? "") });
      return new Response(JSON.stringify({ response: { id: "500", default_affiliation: "777" } }));
    });
    const aff = await new Accelo(env).createContact({
      companyId: "16105", first: "Joe", last: "Morrison", phone: "6784044", email: null, comments: "c",
    });
    expect(aff).toBe("777");
    const body = new URLSearchParams(calls[0].body);
    expect(calls[0].url).toContain("/contacts");
    expect(body.get("company_id")).toBe("16105");
    expect(body.get("firstname")).toBe("Joe");
    expect(body.get("surname")).toBe("Morrison");
    expect(body.has("email")).toBe(false);
  });

  it("looks the affiliation up when Accelo doesn't return it", async () => {
    let n = 0;
    vi.stubGlobal("fetch", async () => {
      n++;
      return new Response(JSON.stringify({ response: n === 1 ? { id: "500" } : [{ id: "888" }] }));
    });
    const aff = await new Accelo(env).createContact({
      companyId: "1", first: "A", last: "", phone: null, email: null, comments: "c",
    });
    expect(aff).toBe("888");
  });
});
