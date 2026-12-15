import { describe, expect, it, vi, afterEach } from "vitest";
import { shiftStartMessage, shiftStartNotice } from "../src/shiftNotice";
import type { Shift } from "../src/schedule";
import type { Env } from "../src/env";

const fri: Shift = { date: "2026-12-18", start: 17 * 60, end: 22 * 60, ext: "3001", tech: "tom ", fieldExt: "1004", fieldTech: "jeremiah", label: "Dec 19-20" };
const rg = (members: [string, string][]) => ({
  Number: "8010", Name: "On-Call", RingStrategy: "RingAll", RingTime: 60, ForwardNoAnswer: { To: "Queue", Number: "8006" },
  Members: members.map(([Number, Name]) => ({ Number, Name })),
});

describe("shiftStartMessage", () => {
  it("names both techs and the ring group, no warning when it matches", () => {
    const t = shiftStartMessage(fri, rg([["3001", "Tom R"], ["1004", "Jeremiah S"]]));
    expect(t).toContain("5 PM–10 PM ET");
    expect(t).toContain("*Help desk:* Tom (3001)");
    expect(t).toContain("*Field:* Jeremiah (1004)");
    expect(t).toContain("Tom R (3001), Jeremiah S (1004)");
    expect(t).not.toContain(":warning:");
    expect(t).toContain("Ring group 8010: already correct");
  });
  it("shows the look-only plan: ring group, Available, and what to put back", () => {
    const t = shiftStartMessage(fri, rg([["3000", "Joe Morrison"]]), undefined, { "3001": "Away", "1004": "Available" });
    expect(t).toContain("look-only, nothing changed in 3CX");
    expect(t).toContain("Set ring group 8010 to Tom (3001), Jeremiah (1004)");
    expect(t).toContain("Set to Available: Tom (3001), now Away");
    expect(t).toContain("Already Available: Jeremiah (1004)");
    expect(t).toContain("At 10 PM: put back Tom (3001) → Away");
    expect(t).toContain("Keep them in until 10 PM");
  });
  it("handles no field tech and an unreadable ring group", () => {
    const t = shiftStartMessage({ ...fri, start: 480, fieldExt: null, fieldTech: null }, null, "3CX 403");
    expect(t).toContain("8 AM–10 PM");
    expect(t).toContain("_none (Open)_");
    expect(t).toContain("couldn't read it from 3CX (3CX 403)");
  });
});

describe("shiftStartNotice", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("posts once per shift", async () => {
    const m = new Map<string, string>();
    m.set("schedule", JSON.stringify({ rawTabs: [{ name: "2026", values: [
      ["2026 On-Call", "Peter", "Open", "Jeremiah", "Lou", "Julian", "Brandon", "", "Joe W", "Tim", "Charles", "Patrick", "Tom", "Dylan"],
      ["Dec 19-20", "", "", "x", "", "", "", "", "", "", "", "", "x", ""],
    ] }] }));
    const env = {
      STATE: { get: async (k: string) => m.get(k) ?? null, put: async (k: string, v: string) => void m.set(k, v), delete: async (k: string) => void m.delete(k) },
      SLACK_WEBHOOK_URL: "https://hooks.example/x", PBX_HOST: "pbx.example",
    } as unknown as Env;
    const posts: string[] = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (url.includes("/connect/token")) return Response.json({ access_token: "t" });
      if (url.includes("Users")) return Response.json({ value: [{ Number: "3001", CurrentProfileName: "Away" }, { Number: "1004", CurrentProfileName: "Available" }] });
      if (url.includes("RingGroups")) return Response.json({ value: [rg([["3001", "Tom R"], ["1004", "Jeremiah S"]])] });
      posts.push(String(init?.body));
      return new Response("ok");
    });
    const at = new Date("2026-12-18T22:01:00Z"); // 5:01 PM ET Friday
    expect(await shiftStartNotice(env, new Date("2026-12-18T21:59:00Z"))).toBeNull(); // 4:59 PM: not yet
    expect(await shiftStartNotice(env, at)).toContain("(Fri Dec 18 5 PM – Sun Dec 20 10 PM ET");
    expect(await shiftStartNotice(env, new Date(at.getTime() + 60_000))).toBeNull();
    // Saturday 2 AM and Sunday noon are inside the same stretch: no second post.
    expect(await shiftStartNotice(env, new Date("2026-12-19T07:00:00Z"))).toBeNull();
    expect(await shiftStartNotice(env, new Date("2026-12-20T17:00:00Z"))).toBeNull();
    expect(posts.length).toBe(1);
    expect(JSON.parse(m.get("shift-status:2026-12-18")!)).toEqual({ endDate: "2026-12-20", end: 1320, status: { "3001": "Away", "1004": "Available" } });
  });
});
