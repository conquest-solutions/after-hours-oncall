import { describe, expect, it } from "vitest";
import type { AcceloDirectory, Affiliation } from "../src/accelo";
import { confidentClient, nameScore, rankClients, toClients } from "../src/hubClients";
import { matchCaller } from "../src/match";

// A made-up registry in the Hub's shape (GET /api/v1/matching/companies).
const raw = {
  companies: [
    { canonical_name: "Three Oaks Center", aliases: [
      { system_name: "accelo", alias: "Northco - Three Oaks Center", system_entity_id: "501" },
      { system_name: "slack", alias: "northco_3_oaks", system_entity_id: "C1" },
      { system_name: "unifi", alias: "Default", system_entity_id: "x" } ] },
    { canonical_name: "1100 Elm Street", aliases: [{ system_name: "accelo", alias: "Northco - 1100 Elm", system_entity_id: "502" }] },
    { canonical_name: "2500 Elm Street", aliases: [{ system_name: "accelo", alias: "2500 Elm", system_entity_id: "503" }] },
    { canonical_name: "Elm Lofts", aliases: [{ system_name: "accelo", alias: "Elm Lofts HOA", system_entity_id: "504" }] },
    { canonical_name: "Brightway Products", aliases: [
      { system_name: "accelo", alias: "Parentco - Brightway Products", system_entity_id: "505" },
      { system_name: "ninjarmm", alias: "Parentco", system_entity_id: "9" } ] },
    { canonical_name: "Parentco Pools", aliases: [{ system_name: "accelo", alias: "Parentco - Pools", system_entity_id: "506" }] },
    { canonical_name: "No Accelo Yet", aliases: [{ system_name: "slack", alias: "no-accelo", system_entity_id: "C2" }] },
  ],
};
const clients = toClients(raw);

describe("Hub client registry", () => {
  it("keeps clients with an Accelo id and drops junk aliases", () => {
    expect(clients.map((c) => c.name)).not.toContain("No Accelo Yet");
    expect(clients[0].names).toContain("northco 3 oaks");
    expect(clients[0].names).not.toContain("Default");
  });
  it("matches a name the caller says that only another system uses", () => {
    expect(confidentClient(rankClients("three oaks", clients))?.client.accelo[0].id).toBe("501");
  });
  it("street numbers must agree", () => {
    expect(nameScore("1100 Elm", "2500 Elm")).toBe(0);
    expect(confidentClient(rankClients("2500 elm", clients))?.client.accelo[0].id).toBe("503");
  });
  it("tolerates a misheard word", () => {
    expect(confidentClient(rankClients("Britway Products", clients))?.client.accelo[0].id).toBe("505");
  });
  it("an ambiguous name picks nobody", () => {
    expect(confidentClient(rankClients("Elm", clients))).toBeNull();
    expect(confidentClient(rankClients("Parentco", clients))).toBeNull();
    expect(rankClients("Acme Widgets", clients)).toEqual([]);
  });
});

const aff = (id: string, companyId: string, first: string, last: string): Affiliation => ({
  id, phone: "", mobile: "", email: "",
  company: { id: companyId, name: `Co ${companyId}` },
  contact: { id: `c${id}`, firstname: first, surname: last },
});
const dir = (affs: Affiliation[]): AcceloDirectory => ({
  async searchAffiliations() { return []; },
  async companyAffiliations(id) { return affs.filter((a) => a.company.id === id); },
  async searchCompanies() { return []; },
});
const ph = { companyId: "999", affiliationId: "9990" };

describe("matchCaller with the Hub registry", () => {
  it("company name Accelo can't find + caller's name → contact", async () => {
    const m = await matchCaller(dir([aff("7", "501", "Dana", "Reyes")]),
      { callbackNumber: null, email: null, name: "Dana Reyes", company: "three oaks" }, ph, clients);
    expect(m).toMatchObject({ method: "hub+name", affiliationId: "7", companyId: "501" });
    expect(m.via).toContain("Hub:");
  });
  it("an ambiguous company still finds the one person with that name", async () => {
    const m = await matchCaller(dir([aff("8", "505", "Sam", "Ortiz"), aff("9", "506", "Lee", "Park")]),
      { callbackNumber: null, email: null, name: "Sam Ortiz", company: "Parentco" }, ph, clients);
    expect(m).toMatchObject({ method: "hub+name", affiliationId: "8" });
  });
  it("confident company, unknown person → company only (needs triage)", async () => {
    const m = await matchCaller(dir([]), { callbackNumber: null, email: null, name: "Nobody", company: "Three Oaks" }, ph, clients);
    expect(m).toMatchObject({ method: "hub", companyId: "501", affiliationId: null });
  });
  it("ambiguous company, unknown person → placeholder", async () => {
    const m = await matchCaller(dir([]), { callbackNumber: null, email: null, name: null, company: "Elm" }, ph, clients);
    expect(m).toMatchObject({ method: "placeholder" });
  });
});
