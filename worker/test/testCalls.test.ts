import { describe, expect, it } from "vitest";
import { slackUrlFor, testDids, type Env } from "../src/env";
import { isTestCall, type CallSegment } from "../src/pbx";
import { testTag } from "../src/slack";
import { hungUpEarly } from "../src/sweep";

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
    // Internal call to 8101 that 5001 forwards out to Matt Teli's cell: still internal (first leg).
    const at = (t: string, r: string) => ({ ...seg(r), StartTime: t });
    expect(isTestCall([
      at("2026-12-16T16:48:54Z", "Dialed:  (16787706393) → Via rule: Default Conquest Outbound Rule (16787706393) → Via trunk: Telnyx (16787706393)"),
      at("2026-12-16T16:47:25Z", "Ended by Joe Morrison (3000)"),
    ], dids)).toBe(true);
    // A real outside caller whose call is later forwarded out: not a test.
    expect(isTestCall([
      at("2026-12-16T16:47:25Z", "Inbound: 5555550100 (5555550100) → Via trunk: Telnyx (+17709532500) → IT Helpdesk (8003)"),
      at("2026-12-16T16:48:54Z", "Dialed:  (16787706393) → Via trunk: Telnyx (16787706393)"),
    ], dids)).toBe(false);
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

import { whoAnswered } from "../src/pbx";
import { emergencyMessage } from "../src/slack";
import { classify } from "../src/classify";
import { ticketBody } from "../src/ticket";

describe("who answered", () => {
  const s = (dn: string, answered: boolean, name: string | null = null): CallSegment => ({
    StartTime: null, Answered: answered, SourceDn: null, SourceCallerId: null, DestinationDn: dn,
    DestinationCallerId: dn, DestinationDisplayName: name, Reason: null,
  });
  it("names the person, not the queue or ring group they answered through", () => {
    expect(whoAnswered([s("8100", true), s("5000", false), s("8010", true, "On-Call (8010)"), s("3001", true, "Thomas Rowlinson (3001)")], "8100", [])).toBe("Thomas Rowlinson (3001)");
  });
  it("a caller waiting in queue 8006 who hangs up is not 'answered'", () => {
    expect(whoAnswered([s("8100", true), s("8006", true, "On-Call (After Hours Management) (8006)")], "8100", [])).toBeNull();
  });
  it("shows in the ticket and the Slack post", () => {
    const d = { title: "x", caller_name: null, company: null, callback_number: null, email: null, problem: "p",
      who_or_what_affected: null, device_or_system: null, when_started: null, error_message: null, best_callback_time: null,
      emergency_requested: true, rate_accepted: true, transfer_attempted: true, spam_or_wrong_number: false, notes: null };
    const cls = classify(d, true, null);
    const match = { method: "placeholder" as const, companyId: "1", companyName: "X", affiliationId: null, contactName: null };
    const by = "Thomas Rowlinson (3001)";
    expect(ticketBody({ recordingId: 1, startedAt: null, callerId: null, callerIdName: null, details: d, summary: null, cls, match, pbxHost: "pbx", answeredBy: by })).toContain(`Answered by: ${by}`);
    expect(emergencyMessage({ cls, details: d, callerId: null, startedAt: null, match, answeredBy: by, ticketId: null, ticketUrl: null }).text).toContain(`answered by ${by}`);
  });
});

describe("pocket dials", () => {
  const at = (t: string, dn: string, r = "") => ({ ...seg(r), StartTime: t, DestinationDn: dn });
  const start = new Date("2026-12-16T19:05:43Z");
  it("ignores a short call that went nowhere", () => {
    expect(hungUpEarly(2.4, [at("2026-12-16T19:05:40Z", "8101", "Ended by Joe Morrison (3000)")], "8101", start)).toBe(true);
  });
  it("still alerts when 3CX passed the caller on to the fallback", () => {
    expect(hungUpEarly(1.5, [at("2026-12-16T19:05:40Z", "8101"), at("2026-12-16T19:05:45Z", "8007")], "8101", start)).toBe(false);
  });
  it("still alerts on a 5 s+ call with no transcript", () => {
    expect(hungUpEarly(6, [at("2026-12-16T19:05:40Z", "8101")], "8101", start)).toBe(false);
  });
});
