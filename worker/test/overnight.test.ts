import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { applyPromptMode, liveMode, MODES, morningReminder, promptModeAt, recordOvernight } from "../src/overnight";
import { classify } from "../src/classify";
import { promptCheck } from "../src/health";
import type { Env } from "../src/env";
import type { Shift } from "../src/schedule";
import type { CallDetails } from "../src/extract";
// @ts-expect-error plain .mjs build script
import { renderPrompts } from "../scripts/build-prompts.mjs";

const et = (iso: string) => new Date(iso); // all times below are UTC; ET = UTC-5 in winter
const holiday = (date: string): Shift => ({ date, start: 540, end: 1260, ext: "3003", tech: "Tim", fieldExt: "1010", fieldTech: "Julian", label: "x" });

describe("prompts", () => {
  it("generated file is up to date with docs/ai-agent (run node scripts/build-prompts.mjs)", () => {
    expect(readFileSync("src/prompts.generated.ts", "utf8")).toBe(renderPrompts());
  });
  it("overnight versions never transfer and never name a time; only the rate version asks for the rate", () => {
    for (const m of ["overnight_rate", "overnight_norate"] as const) {
      const p = MODES[m].prompt;
      expect(p).toContain("call you back in the morning");
      expect(p).not.toMatch(/classify_request_before_handoff|connecting you/i);
      expect(p).not.toContain("<!--");
    }
    expect(MODES.overnight_rate.prompt).toContain("Do you accept the emergency after-hours rate?");
    expect(MODES.overnight_norate.prompt).not.toContain("after-hours rate?");
    expect(MODES.overnight_rate.first).not.toContain("connect you");
  });
});

describe("promptModeAt", () => {
  it("day from 8 AM to 9 PM ET on workdays", () => {
    expect(promptModeAt(et("2026-12-16T13:00:00Z"), []).mode).toBe("day"); // Wed 8:00 AM
    expect(promptModeAt(et("2026-12-17T01:59:00Z"), []).mode).toBe("day"); // Wed 8:59 PM
  });
  it("day from 9 AM to 9 PM ET on Saturdays, Sundays and holidays", () => {
    expect(promptModeAt(et("2026-12-19T13:59:00Z"), [])).toEqual({ mode: "overnight_rate", morning: "2026-12-19" }); // Sat 8:59 AM
    expect(promptModeAt(et("2026-12-19T14:00:00Z"), []).mode).toBe("day"); // Sat 9:00 AM
    expect(promptModeAt(et("2026-12-25T13:30:00Z"), [holiday("2026-12-25")]).mode).toBe("overnight_rate"); // Christmas 8:30 AM
    expect(promptModeAt(et("2026-12-25T14:00:00Z"), [holiday("2026-12-25")]).mode).toBe("day"); // Christmas 9:00 AM
    expect(promptModeAt(et("2026-12-21T01:59:00Z"), []).mode).toBe("day"); // Sun 8:59 PM
    expect(promptModeAt(et("2026-12-21T02:00:00Z"), [])).toEqual({ mode: "overnight_norate", morning: "2026-12-21" }); // Sun 9 PM → Mon
  });
  it("overnight without the rate when the morning is a workday", () => {
    expect(promptModeAt(et("2026-12-17T02:00:00Z"), [])).toEqual({ mode: "overnight_norate", morning: "2026-12-17" }); // Wed 9 PM → Thu
    expect(promptModeAt(et("2026-12-17T12:59:00Z"), []).mode).toBe("overnight_norate"); // Thu 7:59 AM
    expect(promptModeAt(et("2026-12-21T04:00:00Z"), []).mode).toBe("overnight_norate"); // Sun 11 PM → Mon
  });
  it("with the rate when the morning is a Saturday, Sunday or sheet holiday", () => {
    expect(promptModeAt(et("2026-12-19T02:00:00Z"), [])).toEqual({ mode: "overnight_rate", morning: "2026-12-19" }); // Fri 9 PM → Sat
    expect(promptModeAt(et("2026-12-20T07:00:00Z"), []).mode).toBe("overnight_rate"); // Sun 2 AM
    expect(promptModeAt(et("2026-12-25T04:00:00Z"), [holiday("2026-12-25")]).mode).toBe("overnight_rate"); // Thu 11 PM → Christmas
    // A Friday 5 PM shift isn't a morning off.
    expect(promptModeAt(et("2026-12-18T04:00:00Z"), [{ ...holiday("2026-12-18"), start: 1020 }]).mode).toBe("overnight_norate");
  });
});

const d = (over: Partial<CallDetails>): CallDetails =>
  ({ spam_or_wrong_number: false, emergency_requested: true, rate_accepted: null, transfer_attempted: false, ...over }) as CallDetails;

describe("classify overnight", () => {
  it("no-rate night: an emergency is an overnight emergency", () => {
    expect(classify(d({}), false, { rate: false }).outcome).toBe("emergency_overnight");
  });
  it("rate night: yes → overnight emergency; unclear → unconfirmed; no → declined", () => {
    expect(classify(d({ rate_accepted: true }), false, { rate: true })).toMatchObject({ outcome: "emergency_overnight", priority: 1, needsPaging: true });
    expect(classify(d({ rate_accepted: null }), false, { rate: true }).outcome).toBe("rate_unconfirmed");
    expect(classify(d({ rate_accepted: false }), false, { rate: true }).outcome).toBe("rate_declined");
  });
  it("not an emergency stays a normal ticket", () => {
    expect(classify(d({ emergency_requested: false }), false, { rate: false }).outcome).toBe("non_emergency");
  });
});

const settings = (mode: keyof typeof MODES) => ({
  SystemPrompt: MODES[mode].prompt,
  FirstMessage: MODES[mode].first,
  Voice: "marin",
  BossInterruptionSettings: { Interrupt: { Instructions: MODES[mode].interrupt, Action: "approval" }, Block: { Instructions: "", Action: "end" } },
});

function mkEnv() {
  const m = new Map<string, string>();
  const env = {
    STATE: { get: async (k: string) => m.get(k) ?? null, put: async (k: string, v: string) => void m.set(k, v), delete: async (k: string) => void m.delete(k) },
    PBX_HOST: "pbx.example", AI_AGENT_EXT: "8100", SLACK_WEBHOOK_URL: "https://hooks.example/x", ACCELO_DEPLOYMENT: "acme",
  } as unknown as Env;
  return { m, env };
}

describe("applyPromptMode", () => {
  afterEach(() => vi.unstubAllGlobals());
  const pbxStub = (state: { s: ReturnType<typeof settings> | Record<string, unknown> }, calls: string[]) =>
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (url.includes("/connect/token")) return Response.json({ access_token: "t" });
      if (url.includes("hooks.example")) { calls.push(`slack ${init?.body}`); return new Response("ok"); }
      if (init?.method === "PATCH") { calls.push("PATCH"); state.s = JSON.parse(String(init.body)).AgentSettings; return new Response(null, { status: 204 }); }
      return Response.json({ value: [{ Id: 289, AgentSettings: state.s }] });
    });

  it("switches day → overnight at 9 PM, keeps the other settings, and reads back", async () => {
    const { m, env } = mkEnv();
    const state = { s: settings("day") as Record<string, unknown> }; const calls: string[] = [];
    pbxStub(state, calls);
    const r = await applyPromptMode(env, [], et("2026-12-17T02:00:00Z"));
    expect(r).toMatchObject({ action: "switched", mode: "overnight_norate" });
    expect(calls).toEqual(["PATCH"]);
    expect(liveMode(state.s as never)).toBe("overnight_norate");
    expect(state.s.Voice).toBe("marin");
    expect((state.s.BossInterruptionSettings as { Block: unknown }).Block).toEqual({ Instructions: "", Action: "end" });
    expect(m.get("prompt:mode")).toBe("overnight_norate");
    // Next minute: nothing to do, no 3CX call.
    expect((await applyPromptMode(env, [], et("2026-12-17T02:01:00Z"))).action).toBe("none");
    expect(calls).toEqual(["PATCH"]);
  });
  it("won't overwrite a hand-edited prompt", async () => {
    const { env } = mkEnv();
    const state = { s: { ...settings("day"), SystemPrompt: "something else" } as Record<string, unknown> }; const calls: string[] = [];
    pbxStub(state, calls);
    expect((await applyPromptMode(env, [], et("2026-12-17T02:00:00Z"))).action).toBe("refused");
    expect(calls).toEqual([]);
  });
  it("doesn't write when it's already right", async () => {
    const { env } = mkEnv();
    const state = { s: settings("day") as Record<string, unknown> }; const calls: string[] = [];
    pbxStub(state, calls);
    expect((await applyPromptMode(env, [], et("2026-12-16T15:00:00Z"))).action).toBe("none");
    expect(calls).toEqual([]);
  });
  it("PROMPT_SWAP=off does nothing", async () => {
    const { env } = mkEnv();
    (env as unknown as Record<string, string>).PROMPT_SWAP = "off";
    expect((await applyPromptMode(env, [], et("2026-12-17T02:00:00Z"))).action).toBe("off");
  });
});

describe("morningReminder", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("at 8 AM lists the overnight emergencies still open, once", async () => {
    const { m, env } = mkEnv();
    m.set("accelo:token", "tok");
    await recordOvernight(env, "2026-12-17", { ticketId: "1", title: "EMERGENCY – OVERNIGHT: server down", callback: "770-555-0100" });
    await recordOvernight(env, "2026-12-17", { ticketId: "2", title: "EMERGENCY – OVERNIGHT: fixed already", callback: null });
    const posts: string[] = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (url.includes("hooks.example")) { posts.push(String(init?.body)); return new Response("ok"); }
      return Response.json({ response: { standing: url.includes("issues/2") ? "closed" : "open" } });
    });
    expect(await morningReminder(env, et("2026-12-17T12:59:00Z"))).toBeNull(); // 7:59 AM
    const t = await morningReminder(env, et("2026-12-17T13:00:00Z")); // 8:00 AM
    expect(t).toContain("<!channel>");
    expect(t).toContain("#1>");
    expect(t).not.toContain("#2>");
    expect(await morningReminder(env, et("2026-12-17T13:01:00Z"))).toBeNull();
    expect(posts.length).toBe(1);
  });
  it("waits until 9 AM on Saturdays, Sundays and holidays, so 8–9 AM emergencies are included", async () => {
    const { m, env } = mkEnv();
    m.set("accelo:token", "tok");
    await recordOvernight(env, "2026-12-19", { ticketId: "3", title: "EMERGENCY – OVERNIGHT: Sat 8:30", callback: null });
    await recordOvernight(env, "2026-12-25", { ticketId: "4", title: "EMERGENCY – OVERNIGHT: Christmas", callback: null });
    vi.stubGlobal("fetch", async (url: string) => (url.includes("hooks.example") ? new Response("ok") : Response.json({ response: { standing: "open" } })));
    expect(await morningReminder(env, et("2026-12-19T13:00:00Z"))).toBeNull(); // Sat 8:00 AM: not yet
    expect(await morningReminder(env, et("2026-12-19T14:00:00Z"))).toContain("#3>"); // Sat 9:00 AM
    expect(await morningReminder(env, et("2026-12-25T13:30:00Z"), [holiday("2026-12-25")])).toBeNull(); // Christmas 8:30 AM
    expect(await morningReminder(env, et("2026-12-25T14:00:00Z"), [holiday("2026-12-25")])).toContain("#4>"); // Christmas 9:00 AM
  });
});

describe("promptCheck", () => {
  it("ok when right (or within 3 minutes of the switch), fails when wrong or hand-edited", () => {
    expect(promptCheck("day", "day", "day", false).ok).toBe(true);
    expect(promptCheck("day", "overnight_rate", "day", false).ok).toBe(true);
    expect(promptCheck("day", "overnight_rate", "overnight_rate", false).ok).toBe(false);
    expect(promptCheck(null, "day", "day", false).ok).toBe(false);
  });
});
