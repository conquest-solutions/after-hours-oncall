import { describe, expect, it } from "vitest";
import { slackUrlFor, testDids, type Env } from "../src/env";
import { isTestCall, type CallSegment } from "../src/pbx";
import { testTag } from "../src/slack";

const seg = (Reason: string): CallSegment => ({
  StartTime: null, Answered: true, SourceDn: null, SourceCallerId: null, DestinationDn: null,
  DestinationCallerId: null, DestinationDisplayName: null, Reason,
});
const env = (o: Partial<Env>) => ({ SLACK_WEBHOOK_URL: "https://main", ...o }) as Env;

describe("test calls", () => {
  const dids = testDids(env({}));
  it("the test number is a test", () => {
    expect(isTestCall([seg("Inbound: 5555550100 (5555550100) → Via trunk: Telnyx (+17702994626) → Conquest After-Hours (8100) answered")], dids)).toBe(true);
  });
  it("the main number is real", () => {
    expect(isTestCall([seg("Inbound: 5555550100 (5555550100) → Via trunk: Telnyx (+17709532500) → Main menu (8002)")], dids)).toBe(false);
  });
  it("dialed from an extension (no trunk) is a test; no call log is not", () => {
    expect(isTestCall([seg("Joe Morrison (3000) → Conquest Help Desk Overflow (8101) answered")], dids)).toBe(true);
    expect(isTestCall([], dids)).toBe(false);
  });
  it("test posts go to the test channel when set, else the on-call channel without pinging", () => {
    expect(slackUrlFor(env({ SLACK_TEST_WEBHOOK_URL: "https://test" }), true)).toBe("https://test");
    expect(slackUrlFor(env({ SLACK_TEST_WEBHOOK_URL: "https://test" }), false)).toBe("https://main");
    expect(slackUrlFor(env({}), true)).toBe("https://main");
    expect(testTag("<!channel> hi", true, false)).toBe(":test_tube: *TEST CALL*\n(@channel) hi");
    expect(testTag("<!channel> hi", true, true)).toBe(":test_tube: *TEST CALL*\n<!channel> hi");
    expect(testTag("<!channel> hi", false, false)).toBe("<!channel> hi");
  });
});
