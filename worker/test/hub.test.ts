import { afterEach, describe, expect, it, vi } from "vitest";
import { hubRangeUrl, probeHub } from "../src/hub";
import type { Env } from "../src/env";

const mkEnv = () => {
  const m = new Map<string, string>();
  const env = {
    STATE: { get: async (k: string) => m.get(k) ?? null, put: async (k: string, v: string) => void m.set(k, v), delete: async (k: string) => void m.delete(k) },
    SLACK_WEBHOOK_URL: "https://hooks.example/x", HUB_API_KEY: "k",
  } as unknown as Env;
  return { m, env };
};

describe("probeHub", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("records a refusal quietly", async () => {
    const { m, env } = mkEnv();
    const posts: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      if (url.includes("hooks.example")) { posts.push(url); return new Response("ok"); }
      return new Response('{"error":"Field Service needs a signed-in staff member, not an API key"}', { status: 403 });
    });
    expect((await probeHub(env))?.status).toBe(403);
    expect(posts).toEqual([]);
    expect(JSON.parse(m.get("hub:probe")!).error).toContain("signed-in staff");
  });
  it("saves the schedule and posts one note the first time it's readable", async () => {
    const { m, env } = mkEnv();
    const posts: string[] = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (url.includes("hooks.example")) { posts.push(String(init?.body)); return new Response("ok"); }
      return Response.json({ items: [] });
    });
    await probeHub(env);
    await probeHub(env);
    expect(posts.length).toBe(1);
    expect(posts[0]).toContain("Hub on-call schedule is now readable");
    expect(JSON.parse(m.get("hub:oncall")!).body).toBe('{"items":[]}');
  });
});

describe("hubRangeUrl", () => {
  it("asks for from/to dates, from first", () => {
    const u = hubRangeUrl(new Date("2026-12-15T18:00:00Z"));
    expect(u).toContain("?from=2026-12-08&to=2028-01-19");
  });
});
