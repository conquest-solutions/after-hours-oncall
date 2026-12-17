import { afterEach, describe, expect, it, vi } from "vitest";
import { hubEntries, hubRangeUrl, personExt, syncHub } from "../src/hub";
import { shifts } from "../src/schedule";
import type { Env } from "../src/env";

const mkEnv = () => {
  const m = new Map<string, string>();
  const env = {
    STATE: { get: async (k: string) => m.get(k) ?? null, put: async (k: string, v: string) => void m.set(k, v), delete: async (k: string) => void m.delete(k) },
    HUB_API_KEY: "k",
  } as unknown as Env;
  return { m, env };
};

describe("personExt", () => {
  it("maps Hub names to help desk or field extensions", () => {
    expect(personExt("Thomas Rowlinson")).toEqual({ role: "helpdesk", ext: "3001" });
    expect(personExt("Tim Nguyen")).toEqual({ role: "helpdesk", ext: "3003" });
    expect(personExt("Jeremiah Chamlee")).toEqual({ role: "field", ext: "1004" });
    expect(personExt("Brandon Willingham")).toEqual({ role: "field", ext: "1012" });
    expect(personExt("Armando Lopez")).toEqual({ role: "field", ext: "1002" });
    expect(personExt("Joe Walker")).toEqual({ role: "helpdesk", ext: "3002" });
    expect(personExt("Joe Morrison")).toBeNull();
    expect(personExt("Somebody New")).toBeNull();
  });
});

describe("hubEntries", () => {
  it("turns Hub shifts into entries, with the Friday evening derived for a weekend", () => {
    const { entries, warnings } = hubEntries([
      { label: "Weekend", startDate: "2026-12-19", endDate: "2026-12-20", people: [{ name: "Jeremiah Chamlee" }, { name: "Thomas Rowlinson" }] },
      { label: "Christmas", startDate: "2026-12-25", endDate: "2026-12-25", people: [{ name: "Charles Loudermilk" }, { name: "Julian Best" }] },
    ]);
    expect(warnings).toEqual([]);
    expect(entries[0]).toEqual({ label: "Weekend", dates: ["2026-12-19", "2026-12-20"], tech: "Thomas Rowlinson", ext: "3001", fieldTech: "Jeremiah Chamlee", fieldExt: "1004" });
    const all = shifts(entries);
    expect(all.map((s) => `${s.date}@${s.start}`)).toEqual(["2026-12-18@1020", "2026-12-19@540", "2026-12-20@540", "2026-12-25@540"]);
  });
  it("warns about unknown people, two of a role, and an empty shift", () => {
    const { entries, warnings } = hubEntries([
      { label: "Weekend", startDate: "2026-06-20", endDate: "2026-06-21", people: [] },
      { label: "Weekend", startDate: "2026-06-27", endDate: "2026-06-28", people: [{ name: "Tim Nguyen" }, { name: "Patrick Page" }, { name: "New Person" }] },
    ]);
    expect(entries[0].ext).toBeNull();
    expect(entries[1].ext).toBe("3003");
    expect(warnings.join("|")).toContain("two help desk techs");
    expect(warnings.join("|")).toContain('no extension known for "New Person"');
  });
});

describe("syncHub", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("saves the schedule from the Hub", async () => {
    const { m, env } = mkEnv();
    vi.stubGlobal("fetch", async () =>
      Response.json({ shifts: [{ label: "Weekend", startDate: "2026-12-19", endDate: "2026-12-20", people: [{ name: "Tim Nguyen" }] }] }),
    );
    expect((await syncHub(env, new Date("2026-12-15T18:00:00Z")))?.status).toBe(200);
    const saved = JSON.parse(m.get("schedule")!);
    expect(saved.source).toBe("hub");
    expect(saved.entries[0].ext).toBe("3003");
  });
  it("keeps the last good copy when the Hub fails", async () => {
    const { m, env } = mkEnv();
    m.set("schedule", '{"old":true}');
    vi.stubGlobal("fetch", async () => new Response('{"error":"nope"}', { status: 403 }));
    expect((await syncHub(env))?.status).toBe(403);
    expect(m.get("schedule")).toBe('{"old":true}');
    expect(JSON.parse(m.get("hub:probe")!).error).toContain("nope");
  });
});

describe("hubRangeUrl", () => {
  it("asks for from/to dates, from first, under 400 days", () => {
    expect(hubRangeUrl(new Date("2026-12-15T18:00:00Z"))).toContain("?from=2026-12-08&to=2028-01-09");
  });
});
