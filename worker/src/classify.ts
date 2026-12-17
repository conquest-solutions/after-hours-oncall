import type { CallDetails } from "./extract";

/** Accelo ids (see AGENTS.md). */
export const ISSUE_TYPE = { emergency: 18, helpDesk: 14 } as const;
export const PRIORITY = { urgent: 1, high: 2, medium: 3 } as const;

export type Outcome =
  | "emergency_answered" // a tech or manager picked up
  | "emergency_unanswered" // accepted rate, nobody answered (or quiet hours): page until handled
  | "emergency_overnight" // overnight (9 PM–8 AM, 9 AM on off days): nobody rung; callback promised in the morning
  | "rate_declined" // asked for emergency, declined the rate: normal ticket
  | "rate_unconfirmed" // asked for emergency, never gave a clear yes/no to the rate: high, Slack heads-up
  | "non_emergency"
  | "spam";

export interface Classification {
  outcome: Outcome;
  issueType: number;
  priority: number;
  needsPaging: boolean;
  /** Answered by a person although the caller never clearly accepted the after-hours rate (the agent transferred anyway). */
  rateNotAccepted?: boolean;
}

/** Overnight call: `rate` says whether that night's version asked for the after-hours rate. */
export interface Overnight {
  rate: boolean;
}

/** "business": the business-hours overflow agent, which transfers emergencies with no rate question. */
export function classify(
  d: CallDetails,
  humanAnswered: boolean,
  overnight: Overnight | "business" | null = null,
): Classification {
  if (d.spam_or_wrong_number) {
    return { outcome: "spam", issueType: 0, priority: 0, needsPaging: false };
  }
  if (overnight === "business") {
    if (!d.emergency_requested) {
      return { outcome: "non_emergency", issueType: ISSUE_TYPE.helpDesk, priority: PRIORITY.medium, needsPaging: false };
    }
    return humanAnswered
      ? { outcome: "emergency_answered", issueType: ISSUE_TYPE.emergency, priority: PRIORITY.high, needsPaging: false }
      : { outcome: "emergency_unanswered", issueType: ISSUE_TYPE.emergency, priority: PRIORITY.urgent, needsPaging: true };
  }
  // Overnight nobody is rung. An emergency needs a yes to the rate only on nights that ask for it.
  if (overnight && d.emergency_requested && (!overnight.rate || d.rate_accepted === true)) {
    return { outcome: "emergency_overnight", issueType: ISSUE_TYPE.emergency, priority: PRIORITY.urgent, needsPaging: true };
  }
  // The call log is the truth about the transfer: if a person picked up, it was an answered emergency, whatever the
  // transcript says about the rate (2026-12-16: the agent transferred on "how much?").
  if (d.emergency_requested && humanAnswered) {
    return {
      outcome: "emergency_answered", issueType: ISSUE_TYPE.emergency, priority: PRIORITY.high, needsPaging: false,
      ...(d.rate_accepted === true ? {} : { rateNotAccepted: true }),
    };
  }
  if (d.emergency_requested && d.rate_accepted === true) {
    return humanAnswered
      ? { outcome: "emergency_answered", issueType: ISSUE_TYPE.emergency, priority: PRIORITY.high, needsPaging: false }
      : { outcome: "emergency_unanswered", issueType: ISSUE_TYPE.emergency, priority: PRIORITY.urgent, needsPaging: true };
  }
  if (d.emergency_requested && d.rate_accepted === null) {
    return { outcome: "rate_unconfirmed", issueType: ISSUE_TYPE.helpDesk, priority: PRIORITY.high, needsPaging: false };
  }
  if (d.emergency_requested) {
    return { outcome: "rate_declined", issueType: ISSUE_TYPE.helpDesk, priority: PRIORITY.medium, needsPaging: false };
  }
  return { outcome: "non_emergency", issueType: ISSUE_TYPE.helpDesk, priority: PRIORITY.medium, needsPaging: false };
}
