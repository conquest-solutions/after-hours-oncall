import type { Classification } from "./classify";
import type { CallDetails } from "./extract";
import type { Match } from "./match";
import { easternTime } from "./phone";

const LABEL: Record<Classification["outcome"], string> = {
  emergency_answered: "EMERGENCY (answered)",
  emergency_unanswered: "EMERGENCY – NO ONE ANSWERED",
  rate_declined: "After-hours (declined emergency rate)",
  rate_unconfirmed: "Emergency requested – rate NOT confirmed",
  non_emergency: "After-hours",
  spam: "Spam",
};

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
}

export function ticketTitle(t: TicketInput): string {
  const subject = t.details?.title ?? `Call from ${t.callerId ?? "unknown number"}`;
  return `${LABEL[t.cls.outcome]}: ${subject}`.slice(0, 120);
}

export function ticketBody(t: TicketInput): string {
  const d = t.details;
  const line = (label: string, v: string | null | undefined) => (v ? `${label}: ${v}` : null);
  const rows = [
    `Opened automatically from an after-hours call to the AI receptionist.`,
    ``,
    line("Outcome", LABEL[t.cls.outcome]),
    line("Call time", easternTime(t.startedAt)),
    line("Caller ID", [t.callerId, t.callerIdName].filter(Boolean).join(" – ")),
    line("Name", d?.caller_name),
    line("Company (as given)", d?.company),
    line("Callback number", d?.callback_number),
    line("Email", d?.email),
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
    t.match.method === "placeholder" || t.match.method === "company"
      ? "needs-triage: requester not matched to a contact. Fix the company/contact before working the ticket."
      : null,
    line("3CX recording", `https://${t.pbxHost}/#/office/recordings (id ${t.recordingId})`),
  ];
  return rows.filter((r) => r !== null).join("\n").replace(/\n{3,}/g, "\n\n");
}
