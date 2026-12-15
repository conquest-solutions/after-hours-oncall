import { afterEach, describe, expect, it, vi } from "vitest";
import { reportChecks, scheduleChecks, sweepCheck, type Check } from "../src/health";
import type { Env } from "../src/env";
import type { ScheduleEntry } from "../src/schedule";

const NOW = new Date("2026-12-15T17:00:00Z"); // Tue Dec 15, noon ET
const entry = (label: string, dates: string[], ext: string | null): ScheduleEntry => ({
  label, dates, tech: ext ? "Tim" : null, ext, fieldTech: null, fieldExt: null,
});
const saved = (over: Record<string, unknown> = {}) => ({
  receivedAt: "2026-12-15T16:30:00Z",
  tabs: ["2026", "2027"],
  warnings: [],
  entries: [entry("Dec 19-20", ["2026-12-19", "2026-12-20"], "3001"), entry("Dec 26-27", ["2026-12-26", "2026-12-27"], "3006")],
  ...over,
});
const byName = (cs: Check[], n: string) => cs.find((c) => c.name === n)!;

describe("schedule checks", () => {
  it("all good", () => {
    expect(scheduleChecks(saved(), NOW).every((c) => c.ok)).toBe(true);
  });
  it("never received", () => {
    expect(scheduleChecks(null, NOW)[0]).toMatchObject({ name: "sheet", ok: false });
  });
  it("stale after 3 hours", () => {
    expect(byName(scheduleChecks(saved({ receivedAt: "2026-12-15T12:00:00Z" }), NOW), "sheet").ok).toBe(false);
  });
  it("an upcoming weekend with no tech", () => {
    const c = byName(scheduleChecks(saved({ entries: [entry("Dec 19-20", ["2026-12-19", "2026-12-20"], null)] }), NOW), "sheet-upcoming");
    expect(c.ok).toBe(false);
    expect(c.detail).toContain("2026-12-19");
    expect(c.detail).toContain("2026-12-26");
  });
  it("December needs next year's tab", () => {
    expect(byName(scheduleChecks(saved({ tabs: ["2026"] }), NOW), "sheet-next-year").ok).toBe(false);
  });
  it("row warnings", () => {
    expect(byName(scheduleChecks(saved({ warnings: ['"Dec 19-20": no tech marked'] }), NOW), "sheet-rows").ok).toBe(false);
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
    await reportChecks(env, bad, new Date("2026-12-15T17:00:00Z"));
    await reportChecks(env, bad, new Date("2026-12-15T17:05:00Z")); // no repeat
    await reportChecks(env, bad, new Date("2026-12-15T19:05:00Z")); // reminder
    await reportChecks(env, [{ name: "accelo", ok: true, detail: "Accelo API keys work." }], new Date("2026-12-15T19:10:00Z"));
    expect(posts).toHaveLength(3);
    expect(posts[0]).toContain("After-hours system problem:* Accelo token: HTTP 401");
    expect(posts[1]).toContain("still broken");
    expect(posts[2]).toContain("recovered");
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
    await reportChecks(env, [{ name: "3cx", ok: false, detail: "3CX token: HTTP 400" }], NOW);
    expect(urls.some((u) => u.endsWith("/api/v0/issues"))).toBe(true);
  });
});
