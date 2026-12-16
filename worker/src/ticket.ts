import type { Classification } from "./classify";
import type { CallDetails } from "./extract";
import { COMPANY_ONLY, type Match } from "./match";
import { easternTime } from "./phone";

const LABEL: Record<Classification["outcome"], string> = {
  emergency_answered: "EMERGENCY (answered)",
  emergency_unanswered: "EMERGENCY – NO ONE ANSWERED",
  emergency_overnight: "EMERGENCY – OVERNIGHT (call back in the morning)",
  rate_declined: "After-hours (declined emergency rate)",
  rate_unconfirmed: "Emergency requested – rate NOT confirmed",
  non_emergency: "After-hours",
  spam: "Spam",
};

/** What the caller decided about an emergency, in plain words. */
const EMERGENCY_NOTE: Record<Classification["outcome"], string> = {
  emergency_answered: "caller said YES and accepted the after-hours rate; transferred and answered",
  emergency_unanswered: "caller said YES and accepted the after-hours rate; NO ONE ANSWERED the transfer",
  emergency_overnight: "caller said YES (and accepted the after-hours rate where asked); overnight: nobody was called, callback promised in the morning",
  rate_declined: "caller asked for an emergency but DECLINED the after-hours rate; not transferred",
  rate_unconfirmed: "caller asked for an emergency, but the after-hours rate was never confirmed; not transferred",
  non_emergency: "caller said NOT an emergency",
  spam: "n/a",
};

/** Wording for calls the business-hours overflow agent took (help desk busy). */
const OVERFLOW_LABEL: Partial<Record<Classification["outcome"], string>> = {
  emergency_answered: "EMERGENCY – help desk overflow (answered)",
  emergency_unanswered: "EMERGENCY – help desk overflow – sent to Matt Teli's cell",
  non_emergency: "Help desk overflow",
};
const OVERFLOW_NOTE: Partial<Record<Classification["outcome"], string>> = {
  emergency_answered: "caller said YES; transferred and answered",
  emergency_unanswered: "caller said YES; transferred to Matt Teli's cell (ext 5001). Check with him that he took it",
  non_emergency: "caller said NOT an emergency",
};

const RATE_FLAG = "after-hours rate NOT accepted on the call";
const label = (t: TicketInput) =>
  ((t.overflow && OVERFLOW_LABEL[t.cls.outcome]) || LABEL[t.cls.outcome]) + (t.cls.rateNotAccepted ? ` – ${RATE_FLAG}` : "");

export interface TicketInput {
  recordingId: number;
  startedAt: string | null;
  callerId: string | null;
  callerIdName: string | null;
  details: CallDetails | null; // null when there was no transcript
  summary: string | null;
  /** Which reader filled in the details: Claude, or the rule-based reader (no API key). */
  extractedBy?: "claude" | "basic";
  cls: Classification;
  match: Match;
  pbxHost: string;
  /** Taken by the business-hours overflow agent (help desk on break), not the after-hours agent. */
  overflow?: boolean;
  /** Who picked up after the hand-off, e.g. "Thomas Rowlinson (3001)". */
  answeredBy?: string | null;
  /** Came in on the test number or from an internal extension. */
  test?: boolean;
  /** Outside numbers the call was sent to (e.g. Matt Teli's cell): answered or voicemail can't be told apart. */
  sentOutside?: string[];
}

/** One line on where the call went outside 3CX, for the ticket and Slack. */
export function outsideNote(sentOutside: string[] | undefined): string | null {
  if (!sentOutside?.length) return null;
  return `${sentOutside.join(", ")}. Can't tell whether a person answered or it went to voicemail: check with them.`;
}

export function ticketTitle(t: TicketInput): string {
  const subject = t.details?.title ?? `Call from ${t.callerId ?? "unknown number"}`;
  return `${t.test ? "TEST – " : ""}${label(t)}: ${subject}`.slice(0, 120);
}

export function ticketBody(t: TicketInput): string {
  const d = t.details;
  const line = (label: string, v: string | null | undefined) => (v ? `${label}: ${v}` : null);
  const rows = [
    t.overflow
      ? `Opened automatically from a business-hours call the help desk couldn't take (the help desk queue was on break), answered by the overflow AI receptionist.`
      : `Opened automatically from an after-hours call to the AI receptionist.`,
    ``,
    line("Outcome", label(t)),
    line(
      "Emergency",
      !d
        ? null
        : t.cls.rateNotAccepted
          ? `caller asked for an emergency and was transferred and answered, but never clearly accepted the after-hours rate. Confirm the rate with them before billing`
          : (t.overflow && OVERFLOW_NOTE[t.cls.outcome]) || EMERGENCY_NOTE[t.cls.outcome],
    ),
    line("Answered by", t.cls.outcome === "emergency_answered" ? t.answeredBy : null),
    line("Sent to an outside number", outsideNote(t.sentOutside)),
    line("Call time", easternTime(t.startedAt)),
    line("Called from (reference only, not used for matching)", t.callerId),
    line("Name", d?.caller_name),
    line("Company (as given)", d?.company),
    d ? `Callback number: ${d.callback_number || "not given"}` : null,
    d ? `Email: ${d.email || "not given"}` : null,
    line("Best time to call back", d?.best_callback_time),
    ``,
    line("Problem", d?.problem),
    line("Who/what is affected", d?.who_or_what_affected),
    line("Device/system", d?.device_or_system),
    line("Started", d?.when_started),
    line("Error message", d?.error_message),
    line("Notes", d?.notes),
    d ? null : `No transcript was available. Listen to the recording in 3CX (Recordings, id ${t.recordingId}).`,
    d && t.extractedBy !== "basic" ? null : line("3CX summary", t.summary),
    d && t.extractedBy === "basic"
      ? "Details were read from the transcript by simple rules. Check them against the recording before relying on them."
      : null,
    ``,
    line("Accelo match", `${t.match.method}${t.match.contactName ? ` (${t.match.contactName})` : ""}`),
    line("Matched via", t.match.via),
    line("Accelo contact phone", t.match.contactPhone),
    line("Accelo contact email", t.match.contactEmail),
    ...contactNote(t.match),
    line("3CX recording", `https://${t.pbxHost}/#/office/recordings (id ${t.recordingId})`),
  ];
  return rows.filter((r) => r !== null).join("\n").replace(/\n{3,}/g, "\n\n");
}

/** The triage lines for how the ticket's contact was chosen. */
export function contactNote(m: Match): string[] {
  if (m.newContact === "created") {
    return [`needs-triage: ${m.contactName} wasn't in Accelo, so they were added as a new contact at ${m.companyName || "this company"}. Check it isn't a duplicate of an existing contact.`];
  }
  if (!COMPANY_ONLY.includes(m.method)) return [];
  const rows = ["needs-triage: requester not matched to a contact. Fix the company/contact before working the ticket."];
  if (m.newContact === "test") rows.push("Test call: no contact was created. A real call would add the caller as a new contact at this company.");
  if (m.newContact === "failed") rows.push("Adding the caller as a new Accelo contact failed, so Accelo used the company's default contact.");
  return rows;
}
