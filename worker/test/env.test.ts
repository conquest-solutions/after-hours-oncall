import { describe, expect, it } from "vitest";
import { agentExts, isOverflow, type Env } from "../src/env";

const env = (over: Partial<Env>) => ({ AI_AGENT_EXT: "8100", ...over }) as Env;

describe("agent extensions", () => {
  it("only the after-hours agent until OVERFLOW_AGENT_EXT is set", () => {
    expect(agentExts(env({}))).toEqual(["8100"]);
    expect(isOverflow(env({}), "8100")).toBe(false);
    expect(isOverflow(env({}), null)).toBe(false);
  });
  it("adds the overflow agent when set", () => {
    const e = env({ OVERFLOW_AGENT_EXT: " 8101 " });
    expect(agentExts(e)).toEqual(["8100", "8101"]);
    expect(isOverflow(e, "8101")).toBe(true);
    expect(isOverflow(e, "8100")).toBe(false);
  });
});
