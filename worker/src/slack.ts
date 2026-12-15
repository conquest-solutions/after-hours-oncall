import { easternTime } from "./phone";
import type { Classification } from "./classify";
import type { CallDetails } from "./extract";
import type { Match } from "./match";
import { outsideNote } from "./ticket";

/** Slack mrkdwn escaping: stops caller-supplied text from becoming <!channel> pings or links. */
export const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export interface EmergencyAlert {
  cls: Classification;
  details: CallDetails | null;
  callerId: string | null;
  startedAt: string | null;
  match: Match;
  /** Taken by the business-hours overflow agent. */
  overflow?: boolean;
  /** Outside numbers the call was sent to (e.g. Matt Teli's cell). */
  sentOutside?: string[];
  ticketId: string | null; // null in dry run
  ticketUrl: string | null;
}

export function isEmergency(cls: Classification): boolean {
  return (
    cls.outcome === "emergency_answered" ||
    cls.outcome === "emergency_unanswered" ||
    cls.outcome === "emergency_overnight" ||
    cls.outcome === "rate_unconfirmed" ||
    cls.outcome === "rate_declined"
  );
}

export function emergencyMessage(a: EmergencyAlert): { text: string } {
  const d = a.details;
  const head = a.overflow
    ? a.cls.outcome === "emergency_unanswered"
      ? "<!channel> :rotating_light: *Help desk overflow EMERGENCY – NO ONE ANSWERED* (the managers queue didn't pick up)"
      : a.cls.outcome === "emergency_answered"
        ? ":rotating_light: *Help desk overflow emergency* (transferred to the managers, answered)"
        : !d
          ? ":warning: *Help desk overflow call with no transcript.* Listen to the recording."
          : ":telephone_receiver: *Help desk overflow call* (the help desk was on break). Ticket for the help desk."
    : a.cls.outcome === "emergency_unanswered"
      ? "<!channel> :rotating_light: *After-hours EMERGENCY – NO ONE ANSWERED*"
      : a.cls.outcome === "emergency_overnight"
        ? "<!channel> :crescent_moon: *Overnight EMERGENCY.* Nobody was called; the caller was told we'll call back in the morning."
      : a.cls.outcome === "rate_declined"
        ? ":information_source: *Caller asked for an emergency but DECLINED the after-hours rate* (no transfer; normal ticket)."
      : a.cls.outcome === "rate_unconfirmed"
        ? ":warning: *Caller asked for an emergency, but the after-hours rate wasn't confirmed* (no transfer). Please review."
        : a.cls.outcome === "emergency_answered"
          ? ":rotating_light: *After-hours emergency* (answered by on-call)"
          : !d
            ? ":warning: *After-hours call with no transcript.* Listen to the recording: it may or may not be an emergency."
            : ":telephone_receiver: *After-hours call* (not an emergency). Ticket for the help desk.";
  const outside = outsideNote(a.sentOutside);
  const lines = [
    head,
    outside ? `:iphone: *Sent to ${esc(outside)}*` : null,
    `*Caller:* ${esc(d?.caller_name || "not given")}`,
    `*Company:* ${esc(d?.company || "not given")}${
      a.match.companyName && a.match.method !== "placeholder" && a.match.companyName !== d?.company
        ? ` (Accelo: ${esc(a.match.companyName)})`
        : ""
    }`,
    `*Callback:* ${esc(d?.callback_number || "not given")}`,
    `*Email:* ${esc(d?.email || "not given")}`,
    a.match.contactName && a.match.method !== "placeholder"
      ? `*Accelo contact:* ${[a.match.contactName, a.match.contactPhone, a.match.contactEmail].filter(Boolean).map((x) => esc(String(x))).join(", ")}`
      : null,
    d?.problem ? `*Problem:* ${esc(d.problem)}` : null,
    a.startedAt ? `*Call time:* ${esc(easternTime(a.startedAt) ?? a.startedAt)}` : null,
    a.ticketId
      ? `*Ticket:* ${a.ticketUrl ? `<${a.ticketUrl}|#${a.ticketId}>` : `#${a.ticketId}`}`
      : "*Ticket:* not created (dry run)",
    a.match.method === "placeholder" || a.match.method === "company" ? "_Caller not matched to an Accelo contact._" : null,
  ];
  return { text: lines.filter(Boolean).join("\n") };
}

export async function postSlack(webhookUrl: string, body: { text: string }): Promise<void> {
  const res = await fetch(webhookUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`Slack webhook: HTTP ${res.status}`);
}

/** Where 3CX sends a call when the AI agent can't start (the agent's AgentFallback setting). */
export interface FallbackDest {
  number: string | null;
  name: string | null;
}

/** @channel post for a call the AI agent didn't answer: no ticket exists, so someone must follow up. */
export function fallbackMessage(a: { callerId: string | null; startedAt: string | null; agentExt: string; dest: FallbackDest | null }): { text: string } {
  const where = a.dest?.number
    ? `${a.dest.name ? `${esc(a.dest.name)} ` : ""}(${esc(a.dest.number)})`
    : "the agent's fallback";
  return {
    text: [
      `<!channel> :rotating_light: *The AI agent (${esc(a.agentExt)}) didn't answer a call.* 3CX sent it to ${where}. ` +
        "No ticket was made: check whether the caller reached someone, and call them back if not.",
      `*Caller:* ${esc(a.callerId || "unknown number")}`,
      a.startedAt ? `*Call time:* ${esc(easternTime(a.startedAt) ?? a.startedAt)}` : null,
      "_Likely a 3CX AI or OpenAI problem. Check the agent in 3CX (Voice & Chat → AI agents) and test it on 770-299-4626._",
    ].filter(Boolean).join("\n"),
  };
}
