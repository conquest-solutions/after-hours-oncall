import { afterEach, describe, expect, it, vi } from "vitest";
import { reportChecks, scheduleChecks, sweepCheck, type Check } from "../src/health";
import type { Env } from "../src/env";
import type { ScheduleEntry } from "../src/schedule";

const NOW = new Date("2026-12-15T17:00:00Z"); // Tue Dec 15, noon ET
const SAT = new Date("2026-12-19T17:00:00Z"); // Sat Dec 19, noon ET
const FRI = new Date("2026-12-18T17:00:00Z"); // Fri Dec 18, noon ET
const entry = (label: string, dates: string[], ext: string | null): ScheduleEntry => ({
  label, dates, tech: ext ? "Tim" : null, ext, fieldTech: null, fieldExt: null,
});
const saved = (over: Record<string, unknown> = {}) => ({
  receivedAt: "2026-12-15T16:30:00Z",
  source: "hub",
  warnings: [],
  entries: [entry("Weekend", ["2026-12-19", "2026-12-20"], "3001"), entry("Weekend", ["2026-12-26", "2026-12-27"], "3006")],
  ...over,
});
const byName = (cs: Check[], n: string) => cs.find((c) => c.name === n);

describe("schedule checks", () => {
  it("all good, and nothing about future shifts on a weekday", () => {
    const cs = scheduleChecks(saved(), NOW);
    expect(cs.every((c) => c.ok)).toBe(true);
    expect(byName(cs, "schedule-today")).toBeUndefined();
  });
  it("never read from the Hub (or only the old sheet copy)", () => {
    expect(scheduleChecks(null, NOW)[0]).toMatchObject({ name: "hub", ok: false });
    expect(scheduleChecks({ ...saved(), source: undefined }, NOW, { status: 403, error: "nope" })[0].detail).toContain("HTTP 403 nope");
  });
  it("stale after 2 hours", () => {
    expect(byName(scheduleChecks(saved({ receivedAt: "2026-12-15T14:00:00Z" }), NOW), "hub")!.ok).toBe(false);
  });
  it("an empty weekend is flagged only on the day (Friday for the Friday evening)", () => {
    const empty = saved({ entries: [entry("Weekend", ["2026-12-19", "2026-12-20"], null)] });
    expect(byName(scheduleChecks({ ...empty, receivedAt: NOW.toISOString() }, NOW), "schedule-today")).toBeUndefined();
    expect(byName(scheduleChecks({ ...empty, receivedAt: FRI.toISOString() }, FRI), "schedule-today")!.ok).toBe(false);
    expect(byName(scheduleChecks({ ...empty, receivedAt: SAT.toISOString() }, SAT), "schedule-today")!.ok).toBe(false);
    expect(byName(scheduleChecks(saved({ receivedAt: SAT.toISOString() }), SAT), "schedule-today")!.ok).toBe(true);
  });
  it("a weekend with no shift at all is flagged on the day", () => {
    expect(byName(scheduleChecks(saved({ entries: [], receivedAt: SAT.toISOString() }), SAT), "schedule-today")!.ok).toBe(false);
  });
});

describe("sweep checks", () => {
  it("failing, stale, and failed tickets", () => {
    expect(sweepCheck({ at: NOW.toISOString(), ok: false, error: "3CX token: HTTP 400", failed: [] }, NOW)[0].ok).toBe(false);
    expect(sweepCheck({ at: "2026-12-15T16:40:00Z", ok: true, failed: [] }, NOW)[0].ok).toBe(false);
    const t = sweepCheck({ at: NOW.toISOString(), ok: true, failed: [{ recordingId: 5, detail: "Accelo POST issues: HTTP 500" }] }, NOW);
    expect(t[0].ok).toBe(true);
    expect(t[1]).toMatchObject({ name: "tickets", ok: false });
  });
});

describe("alerting", () => {
  afterEach(() => vi.unstubAllGlobals());
  const kv = () => {
    const m = new Map<string, string>();
    return {
      get: async (k: string) => m.get(k) ?? null,
      put: async (k: string, v: string) => void m.set(k, v),
      delete: async (k: string) => void m.delete(k),
      list: async () => ({ keys: [...m.keys()].map((name) => ({ name })) }),
    };
  };
  it("alerts once, reminds after 2 hours, then reports recovery", async () => {
    const posts: string[] = [];
    vi.stubGlobal("fetch", async (_u: string, init: RequestInit) => {
      posts.push(JSON.parse(String(init.body)).text);
      return new Response("ok");
    });
    const env = { STATE: kv(), SLACK_WEBHOOK_URL: "https://hooks.example/x" } as unknown as Env;
    const bad: Check[] = [{ name: "accelo", ok: false, detail: "Accelo token: HTTP 401", fix: "check keys" }];
    await reportChecks(env, bad, new Date("2026-12-15T16:50:00Z")); // 1st failure: quiet
    await reportChecks(env, bad, new Date("2026-12-15T16:55:00Z")); // 2nd: quiet
    await reportChecks(env, bad, new Date("2026-12-15T17:00:00Z")); // 3rd in a row: alert
    await reportChecks(env, bad, new Date("2026-12-15T17:05:00Z")); // no repeat
    await reportChecks(env, bad, new Date("2026-12-15T19:05:00Z")); // reminder
    await reportChecks(env, [{ name: "accelo", ok: true, detail: "Accelo API keys work." }], new Date("2026-12-15T19:10:00Z"));
    expect(posts).toHaveLength(3);
    expect(posts[0]).toContain("After-hours system problem:* Accelo token: HTTP 401");
    expect(posts[1]).toContain("still broken");
    expect(posts[2]).toContain("recovered");
  });
  it("a blip (fewer than 3 failures in a row) posts nothing, not even a recovery", async () => {
    const posts: string[] = [];
    vi.stubGlobal("fetch", async (_u: string, init: RequestInit) => { posts.push(String(init.body)); return new Response("ok"); });
    const env = { STATE: kv(), SLACK_WEBHOOK_URL: "https://hooks.example/x" } as unknown as Env;
    const bad: Check[] = [{ name: "3cx", ok: false, detail: "3CX token: HTTP 520" }];
    const good: Check[] = [{ name: "3cx", ok: true, detail: "3CX API key works." }];
    await reportChecks(env, bad, new Date("2026-12-16T07:10:00Z"));
    await reportChecks(env, bad, new Date("2026-12-16T07:15:00Z"));
    await reportChecks(env, good, new Date("2026-12-16T07:20:00Z"));
    await reportChecks(env, bad, new Date("2026-12-16T07:25:00Z")); // count restarted
    await reportChecks(env, bad, new Date("2026-12-16T07:30:00Z"));
    expect(posts).toEqual([]);
  });
  it("falls back to an Accelo ticket when Slack fails", async () => {
    const urls: string[] = [];
    vi.stubGlobal("fetch", async (u: string) => {
      urls.push(u);
      if (u.startsWith("https://hooks")) return new Response("no", { status: 404 });
      if (u.includes("/oauth2/")) return Response.json({ access_token: "t", expires_in: 86400 });
      return Response.json({ response: { id: "777" } });
    });
    const env = {
      STATE: kv(), SLACK_WEBHOOK_URL: "https://hooks.example/x", ACCELO_DEPLOYMENT: "x", ACCELO_CLIENT_ID: "a",
      ACCELO_CLIENT_SECRET: "b", ACCELO_PLACEHOLDER_COMPANY_ID: "1", ACCELO_PLACEHOLDER_AFFILIATION_ID: "2",
    } as unknown as Env;
    for (let i = 0; i < 3; i++) await reportChecks(env, [{ name: "3cx", ok: false, detail: "3CX token: HTTP 400" }], NOW);
    expect(urls.some((u) => u.endsWith("/api/v0/issues"))).toBe(true);
  });
});
