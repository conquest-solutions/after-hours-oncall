import type { CallDetails } from "./extract";

/** Accelo ids (see AGENTS.md). */
export const ISSUE_TYPE = { emergency: 18, helpDesk: 14 } as const;
export const PRIORITY = { urgent: 1, high: 2, medium: 3 } as const;

export type Outcome =
  | "emergency_answered" // a tech or manager picked up
  | "emergency_unanswered" // accepted rate, nobody answered (or quiet hours): page until handled
  | "rate_declined" // asked for emergency, declined the rate: normal ticket
  | "rate_unconfirmed" // asked for emergency, never gave a clear yes/no to the rate: high, Slack heads-up
  | "non_emergency"
  | "spam";

export interface Classification {
  outcome: Outcome;
  issueType: number;
  priority: number;
  needsPaging: boolean;
}

export function classify(d: CallDetails, humanAnswered: boolean): Classification {
  if (d.spam_or_wrong_number) {
    return { outcome: "spam", issueType: 0, priority: 0, needsPaging: false };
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
