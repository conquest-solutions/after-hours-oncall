import { describe, expect, it } from "vitest";
import type { AcceloDirectory, Affiliation, Company } from "../src/accelo";
import { classify } from "../src/classify";
import type { CallDetails } from "../src/extract";
import { matchCaller } from "../src/match";
import { humanAnswered, outsideLegs, talkSeconds, type CallSegment } from "../src/pbx";
import { dashedTail, last10, samePhone } from "../src/phone";
import { emergencyMessage } from "../src/slack";
import { ticketBody, ticketTitle } from "../src/ticket";

const details = (over: Partial<CallDetails> = {}): CallDetails => ({
  title: "Server down",
  caller_name: "Pat Smith",
  company: "Acme Widgets",
  callback_number: null,
  email: null,
  problem: "Server is down",
  who_or_what_affected: null,
  device_or_system: null,
  when_started: null,
  error_message: null,
  best_callback_time: null,
  emergency_requested: false,
  rate_accepted: null,
  transfer_attempted: false,
  spam_or_wrong_number: false,
  notes: null,
  ...over,
});

describe("phone", () => {
  it("normalizes", () => {
    expect(last10("+1 (678) 680-3502")).toBe("6786803502");
    expect(dashedTail("16786803502")).toBe("680-3502");
    expect(samePhone("678-680-3502", "+16786803502")).toBe(true);
    expect(samePhone("", "")).toBe(false);
  });
});

describe("classify", () => {
  it("non-emergency → help desk, medium", () => {
    expect(classify(details(), false)).toMatchObject({ outcome: "non_emergency", issueType: 14, priority: 3 });
  });
  it("accepted emergency, answered → emergency, high", () => {
    const c = classify(details({ emergency_requested: true, rate_accepted: true, transfer_attempted: true }), true);
    expect(c).toMatchObject({ outcome: "emergency_answered", issueType: 18, priority: 2, needsPaging: false });
  });
  it("accepted emergency, nobody answered → urgent + paging", () => {
    const c = classify(details({ emergency_requested: true, rate_accepted: true, transfer_attempted: true }), false);
    expect(c).toMatchObject({ outcome: "emergency_unanswered", issueType: 18, priority: 1, needsPaging: true });
  });
  it("declined rate → help desk", () => {
    expect(classify(details({ emergency_requested: true, rate_accepted: false }), false).outcome).toBe("rate_declined");
    expect(classify(details({ emergency_requested: true, rate_accepted: null }), false)).toMatchObject({ outcome: "rate_unconfirmed", priority: 2 });
  });
  it("trusts the call log: a person answered means answered, even without a yes to the rate", () => {
    for (const rate of [null, false] as const) {
      const c = classify(details({ emergency_requested: true, rate_accepted: rate }), true);
      expect(c).toMatchObject({ outcome: "emergency_answered", issueType: 18, rateNotAccepted: true });
    }
    expect(classify(details({ emergency_requested: true, rate_accepted: true }), true).rateNotAccepted).toBeUndefined();
  });
  it("spam → no ticket", () => {
    expect(classify(details({ spam_or_wrong_number: true }), false).outcome).toBe("spam");
  });
});

describe("humanAnswered", () => {
  const seg = (dn: string, answered: boolean, callerId: string | null = null): CallSegment => ({
    StartTime: "2026-12-14T03:00:00Z", Answered: answered, SourceDn: "3000", SourceCallerId: null,
    DestinationDn: dn, DestinationCallerId: callerId, DestinationDisplayName: null, Reason: null,
  });
  it("ignores the AI agent and IVRs", () => {
    expect(humanAnswered([seg("8100", true), seg("8002", true), seg("5000", false)], "8100", ["8002"])).toBe(false);
  });
  it("a transfer to 911 is not an answer", () => {
    const s911 = seg("10002", true, "911"); // as the test call logged it: trunk DN, caller id 911
    expect(humanAnswered([seg("8100", true), s911], "8100", [])).toBe(false);
  });
  it("a declined ring that lands in voicemail is not an answer", () => {
    // as the 2026-12-14 test logged it: 3000 Busy (unanswered), then "Voicemail Box (3000)" answered
    const vm = { ...seg("3000", true), DestinationDisplayName: "Voicemail Box (3000)" };
    expect(humanAnswered([seg("8100", true), seg("3000", false), vm], "8100", [])).toBe(false);
  });
  it("counts a tech on a 3CX extension, but never an outside mobile (could be its voicemail)", () => {
    const mobile = { ...seg("10002", true, "6785550100"), TalkingDuration: "PT1M5.2S" };
    expect(humanAnswered([seg("8100", true), mobile], "8100", ["8002"])).toBe(false);
    expect(humanAnswered([seg("8100", true), seg("3006", true)], "8100", ["8002"])).toBe(true);
  });
  it("a short answered mobile leg (its voicemail) is not an answer", () => {
    const vm = { ...seg("10002", true, "6785550100"), TalkingDuration: "PT12.5S" };
    expect(humanAnswered([seg("8100", true), vm], "8100", [])).toBe(false);
  });
  it("parses talk time", () => {
    expect(talkSeconds("PT2M19.276S")).toBeCloseTo(139.276);
    expect(talkSeconds("PT1H0M3S")).toBe(3603);
    expect(talkSeconds(null)).toBe(0);
  });
});

const aff = (id: string, companyId: string, first: string, last: string, phone = "", email = ""): Affiliation => ({
  id, phone, mobile: "", email,
  company: { id: companyId, name: `Co ${companyId}` },
  contact: { id: `c${id}`, firstname: first, surname: last },
});

function fakeDir(affs: Affiliation[], companies: Company[] = []): AcceloDirectory {
  return {
    async searchAffiliations(text) {
      const t = text.toLowerCase();
      return affs.filter((a) => a.phone.replace(/\D/g, "").includes(t.replace(/\D/g, "") || "~") || a.email.toLowerCase().includes(t));
    },
    async companyAffiliations(id) { return affs.filter((a) => a.company.id === id); },
    async searchCompanies(text) { return companies.filter((c) => c.name.toLowerCase().includes(text.toLowerCase())); },
  };
}
const ph = { companyId: "999", affiliationId: "9990" };

describe("matchCaller", () => {
  it("matches by the callback number the caller gave", async () => {
    const dir = fakeDir([aff("1", "10", "Pat", "Smith", "6786803502")]);
    const m = await matchCaller(dir, { callbackNumber: "678-680-3502", email: null, name: null, company: null }, ph);
    expect(m).toMatchObject({ method: "phone", affiliationId: "1" });
  });
  it("never uses the caller ID: nothing said → placeholder", async () => {
    const dir = fakeDir([aff("1", "10", "Pat", "Smith", "6786803502")]);
    const m = await matchCaller(dir, { callbackNumber: null, email: null, name: null, company: null }, ph);
    expect(m).toMatchObject({ method: "placeholder" });
  });
  it("shared main line: narrows by name", async () => {
    const dir = fakeDir([aff("1", "10", "Pat", "Smith", "7705550100"), aff("2", "10", "Lee", "Jones", "7705550100")]);
    const m = await matchCaller(dir, { callbackNumber: "7705550100", email: null, name: "Lee Jones", company: null }, ph);
    expect(m).toMatchObject({ method: "phone", affiliationId: "2" });
  });
  it("shared main line, unknown person → company only", async () => {
    const dir = fakeDir([aff("1", "10", "Pat", "Smith", "7705550100"), aff("2", "10", "Lee", "Jones", "7705550100")]);
    const m = await matchCaller(dir, { callbackNumber: "7705550100", email: null, name: "Sam", company: null }, ph);
    expect(m).toMatchObject({ method: "company", companyId: "10", affiliationId: null });
  });
  it("falls back to email", async () => {
    const dir = fakeDir([aff("3", "11", "Kim", "Lee", "", "kim@acme.com")]);
    const m = await matchCaller(dir, { callbackNumber: null, email: "Kim@Acme.com", name: null, company: null }, ph);
    expect(m).toMatchObject({ method: "email", affiliationId: "3" });
  });
  it("company + name, then exact company only", async () => {
    const companies = [{ id: "12", name: "Acme Widgets", phone: "" }];
    const dir = fakeDir([aff("4", "12", "Pat", "Smith")], companies);
    const c = { callbackNumber: null, email: null, company: "Acme Widgets" };
    expect(await matchCaller(dir, { ...c, name: "Pat Smith" }, ph)).toMatchObject({ method: "company+name", affiliationId: "4" });
    expect(await matchCaller(dir, { ...c, name: "Nobody" }, ph)).toMatchObject({ method: "company", companyId: "12" });
  });
  it("Steven matches Stephen Smith at a company whose name only starts the same", async () => {
    const companies = [{ id: "16229", name: "Smith Farm Supply LLC - HQ", phone: "" }];
    const dir = fakeDir([aff("29578", "16229", "Stephen", "Smith")], companies);
    const m = await matchCaller(dir, { callbackNumber: null, email: null, name: "Steven Smith", company: "Smith Farm Supply" }, ph);
    expect(m).toMatchObject({ method: "company+name", affiliationId: "29578" });
  });
  it("no fuzzy company-only match; placeholder instead", async () => {
    const dir = fakeDir([], [{ id: "12", name: "Acme Widgets Inc", phone: "" }]);
    const m = await matchCaller(dir, { callbackNumber: null, email: null, name: null, company: "Acme" }, ph);
    expect(m).toMatchObject({ method: "placeholder", companyId: "999" });
  });
});

describe("declined emergency is noted", () => {
  const match = { method: "placeholder" as const, companyId: "999", companyName: "X", affiliationId: "9990", contactName: null };
  it("in the ticket and in Slack", () => {
    const d = details({ emergency_requested: true, rate_accepted: false });
    const cls = classify(d, false);
    const body = ticketBody({ recordingId: 1, startedAt: null, callerId: null, callerIdName: null, details: d, summary: null, cls, match, pbxHost: "pbx" });
    expect(body).toContain("Emergency: caller asked for an emergency but DECLINED the after-hours rate");
    const { text } = emergencyMessage({ cls, details: d, callerId: null, startedAt: null, match, ticketId: null, ticketUrl: null });
    expect(text).toContain("DECLINED the after-hours rate");
  });
  it("a plain no is noted in the ticket", () => {
    const d = details();
    const body = ticketBody({ recordingId: 1, startedAt: null, callerId: null, callerIdName: null, details: d, summary: null, cls: classify(d, false), match, pbxHost: "pbx" });
    expect(body).toContain("Emergency: caller said NOT an emergency");
  });
});

describe("slack", () => {
  const match = { method: "phone" as const, companyId: "10", companyName: "Acme", affiliationId: "1", contactName: "Pat Smith" };
  it("answered without a yes to the rate: says answered, and flags the rate", () => {
    const d = details({ emergency_requested: true, rate_accepted: null, problem: "Phones are down" });
    const cls = classify(d, true);
    const t = { recordingId: 1, startedAt: null, callerId: null, callerIdName: null, details: d, summary: null, cls, match, pbxHost: "pbx", answeredBy: "Joe Morrison (3000)" };
    expect(ticketTitle(t)).toBe("EMERGENCY (answered) – after-hours rate NOT accepted on the call: " + (d.title ?? "Call from unknown number"));
    const body = ticketBody(t);
    expect(body).toContain("Answered by: Joe Morrison (3000)");
    expect(body).toContain("never clearly accepted the after-hours rate");
    expect(body).not.toContain("not transferred");
    const { text } = emergencyMessage({ cls, details: d, callerId: null, startedAt: null, match, answeredBy: "Joe Morrison (3000)", ticketId: null, ticketUrl: null });
    expect(text).toContain("answered by Joe Morrison (3000)");
    expect(text).toContain("never clearly accepted the after-hours rate");
    expect(text).not.toContain("no transfer");
  });
  it("unanswered emergency pings @channel and links the ticket", () => {
    const d = details({ emergency_requested: true, rate_accepted: true, transfer_attempted: true, problem: "Phones down <!channel>" });
    const { text } = emergencyMessage({
      cls: classify(d, false), details: d, callerId: "7705550100", startedAt: "2026-12-14T03:00:00Z", match,
      ticketId: "123", ticketUrl: "https://x.accelo.com/?action=view_issue&id=123",
    });
    expect(text.startsWith("<!channel>")).toBe(true);
    expect(text).toContain("<https://x.accelo.com/?action=view_issue&id=123|#123>");
    expect(text).toContain("&lt;!channel&gt;"); // caller text can't ping the channel
  });
  it("shows the caller's callback and email, and the Accelo contact's", () => {
    const d = details({ emergency_requested: true, rate_accepted: true, transfer_attempted: true, callback_number: "7708451715", email: "ssmith@smithfarmsupply.com" });
    const m = { ...match, contactPhone: "706-631-9305", contactEmail: "ssmith@smithfarmsupply.com" };
    const cls = classify(d, false);
    const { text } = emergencyMessage({ cls, details: d, callerId: null, startedAt: null, match: m, ticketId: null, ticketUrl: null });
    expect(text).toContain("*Callback:* 7708451715");
    expect(text).toContain("*Email:* ssmith@smithfarmsupply.com");
    expect(text).toContain("*Accelo contact:* Pat Smith, 706-631-9305, ssmith@smithfarmsupply.com");
    const body = ticketBody({ recordingId: 1, startedAt: null, callerId: null, callerIdName: null, details: d, summary: null, cls, match: m, pbxHost: "pbx" });
    expect(body).toContain("Callback number: 7708451715");
    expect(body).toContain("Email: ssmith@smithfarmsupply.com");
    expect(body).toContain("Accelo contact phone: 706-631-9305");
    const none = details({ emergency_requested: true, rate_accepted: true, transfer_attempted: true });
    const b2 = ticketBody({ recordingId: 1, startedAt: null, callerId: null, callerIdName: null, details: none, summary: null, cls: classify(none, false), match, pbxHost: "pbx" });
    expect(b2).toContain("Email: not given");
  });
  it("non-emergency calls post too, without a ping", () => {
    const d = details();
    const { text } = emergencyMessage({ cls: classify(d, false), details: d, callerId: null, startedAt: null, match, ticketId: "9", ticketUrl: null });
    expect(text).toContain("After-hours call* (not an emergency)");
    expect(text).not.toContain("<!channel>");
    expect(text).toContain("*Ticket:* #9");
  });
  it("answered emergency doesn't ping", () => {
    const d = details({ emergency_requested: true, rate_accepted: true, transfer_attempted: true });
    const { text } = emergencyMessage({ cls: classify(d, true), details: d, callerId: null, startedAt: null, match, ticketId: null, ticketUrl: null });
    expect(text).not.toContain("<!channel>");
    expect(text).toContain("dry run");
  });
});

describe("business-hours overflow agent", () => {
  const match = { method: "placeholder" as const, companyId: "999", companyName: "X", affiliationId: "9990", contactName: null };
  it("an emergency needs no rate and goes by whether the managers answered", () => {
    const d = details({ emergency_requested: true, rate_accepted: null, transfer_attempted: true });
    expect(classify(d, true, "business").outcome).toBe("emergency_answered");
    const un = classify(d, false, "business");
    expect(un.outcome).toBe("emergency_unanswered");
    expect(un.needsPaging).toBe(true);
    expect(classify(details(), false, "business").outcome).toBe("non_emergency");
    expect(classify(details({ spam_or_wrong_number: true }), false, "business").outcome).toBe("spam");
  });
  it("tickets and Slack say help desk overflow, not after-hours", () => {
    const d = details({ emergency_requested: true, transfer_attempted: true });
    const cls = classify(d, false, "business");
    const t = { recordingId: 1, startedAt: null, callerId: null, callerIdName: null, details: d, summary: null, cls, match, pbxHost: "pbx", overflow: true };
    const body = ticketBody(t);
    expect(body).toContain("help desk couldn't take");
    expect(body).toContain("Outcome: EMERGENCY – help desk overflow – sent to Matt Teli's cell");
    expect(body).not.toContain("after-hours rate");
    const { text } = emergencyMessage({ cls, details: d, callerId: null, startedAt: null, match, overflow: true, ticketId: null, ticketUrl: null });
    expect(text.startsWith(":rotating_light: *Help desk overflow emergency* – transferred to Matt Teli's cell")).toBe(true);
    expect(text).not.toContain("<!channel>");
    const plain = details();
    const msg = emergencyMessage({ cls: classify(plain, false, "business"), details: plain, callerId: null, startedAt: null, match, overflow: true, ticketId: null, ticketUrl: null });
    expect(msg.text).toContain("*Help desk overflow call*");
    expect(msg.text.startsWith("<!channel>")).toBe(false);
  });
});

describe("calls that end on an outside number (Matt Teli's cell)", () => {
  const seg = (dn: string, answered: boolean, callerId: string | null = null, talk = "PT0S"): CallSegment => ({
    StartTime: "2026-12-14T03:00:00Z", Answered: answered, SourceDn: "8006", SourceCallerId: null,
    DestinationDn: dn, DestinationCallerId: callerId, DestinationDisplayName: null, Reason: null, TalkingDuration: talk,
  });
  const teli = seg("10002", true, "+16787706393", "PT1M30S");
  it("never counts as answered, even after a long talk (it may be his voicemail)", () => {
    expect(humanAnswered([seg("8100", true), seg("1200", false), teli], "8100", [])).toBe(false);
    expect(humanAnswered([seg("8100", true), seg("1200", true), teli], "8100", [])).toBe(true); // a manager on 3CX did answer
  });
  it("is named in the ticket and in Slack, with the @channel", () => {
    const sent = outsideLegs([seg("8100", true), teli, seg("10003", true, "911")]);
    expect(sent).toEqual(["Matt Teli's cell (678-770-6393)"]);
    expect(outsideLegs([seg("10002", false, "7705550100")])).toEqual(["770-555-0100"]);
    const d = details({ emergency_requested: true, rate_accepted: true, transfer_attempted: true });
    const cls = classify(d, false);
    const match = { method: "placeholder" as const, companyId: "999", companyName: "X", affiliationId: "9990", contactName: null };
    const body = ticketBody({ recordingId: 1, startedAt: null, callerId: null, callerIdName: null, details: d, summary: null, cls, match, pbxHost: "pbx", sentOutside: sent });
    expect(body).toContain("Sent to an outside number: Matt Teli's cell (678-770-6393). Can't tell whether a person answered or it went to voicemail");
    const { text } = emergencyMessage({ cls, details: d, callerId: null, startedAt: null, match, sentOutside: sent, ticketId: null, ticketUrl: null });
    expect(text.startsWith("<!channel>")).toBe(true);
    expect(text).toContain(":iphone: *Sent to Matt Teli's cell (678-770-6393).");
  });
});

describe("AI agent fallback alert", () => {
  it("pings @channel with the caller, the time and where 3CX sent the call", async () => {
    const { fallbackMessage } = await import("../src/slack");
    const { text } = fallbackMessage({
      callerId: "+17705550100", startedAt: "2026-12-19T03:00:00Z", agentExt: "8100",
      dest: { number: "8010", name: "On-Call" },
    });
    expect(text.startsWith("<!channel> :rotating_light: *The AI agent (8100) didn't answer a call.* 3CX sent it to On-Call (8010).")).toBe(true);
    expect(text).toContain("*Caller:* +17705550100");
    expect(text).toContain("No ticket was made");
    expect(fallbackMessage({ callerId: null, startedAt: null, agentExt: "8100", dest: null }).text).toContain("sent it to the agent's fallback");
  });
});
