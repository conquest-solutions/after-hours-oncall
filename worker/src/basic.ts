import type { CallDetails } from "./extract";

/**
 * Rule-based extraction from a 3CX transcript, used when no ANTHROPIC_API_KEY is set.
 *
 * It walks the conversation, works out which question each agent turn ended on, and files the
 * caller's next answer(s) under that question. Less reliable than the Claude extractor on messy
 * calls (answers out of order, corrections), so the ticket says the details were read automatically.
 *
 * Transcript lines look like: `[00:00:16] [7708451715 (7708451715)]: John Snow.`
 * The agent's lines carry its extension: `[Conquest After-Hours (8100)]`.
 */

type Field = "name" | "company" | "callback" | "email" | "emergency" | "problem" | "notes" | "rate";

interface Turn {
  agent: boolean;
  text: string;
}

/** Phrases that identify the question an agent turn asks. The one said last in the turn wins. */
const QUESTIONS: [Field, RegExp][] = [
  ["name", /\byour name\b/gi],
  ["company", /\bcompany\b/gi],
  ["callback", /\bcallback number\b|\bcall ?back number\b|\bbest number\b/gi],
  ["email", /\be-?mail address\b|\byour e-?mail\b/gi],
  ["emergency", /\bis this an emergency\b|\btreat it as an emergency\b/gi],
  ["problem", /\bwhat'?s going on\b|\bwhat'?s the problem\b|\bwhat is the problem\b/gi],
  ["notes", /\banything else\b/gi],
  ["rate", /\bafter[- ]hours (emergency )?rate\b|\bconfirm, yes or no\b/gi],
];

export function parseTurns(transcript: string, agentExt: string): Turn[] {
  const turns: Turn[] = [];
  const re = /^\s*\[\d{1,2}:\d{2}:\d{2}\]\s*\[([^\]]*)\]:\s*(.*)$/;
  for (const raw of transcript.split(/\r?\n/)) {
    const m = re.exec(raw);
    if (m) {
      turns.push({ agent: m[1].includes(`(${agentExt})`), text: m[2].trim() });
    } else if (turns.length && raw.trim()) {
      turns[turns.length - 1].text += ` ${raw.trim()}`;
    }
  }
  return turns;
}

/** The question an agent turn ends on, or null if it asks none we track. */
export function lastQuestion(text: string): Field | null {
  let best: Field | null = null;
  let at = -1;
  for (const [field, re] of QUESTIONS) {
    re.lastIndex = 0;
    for (let m = re.exec(text); m; m = re.exec(text)) {
      if (m.index > at) {
        at = m.index;
        best = field;
      }
    }
  }
  return best;
}

export function yesNo(text: string): boolean | null {
  // Judge by how the answer starts: "Yes, the printer is not working" is a yes.
  const head = text.toLowerCase().replace(/[^a-z' ]/g, " ").trim().split(/\s+/).slice(0, 4).join(" ");
  const no = /^(no|nope|nah|not really|not an emergency|it'?s not|it isn'?t|i don'?t|decline)\b/.test(head);
  const yes = /^(yes|yeah|yep|yup|sure|correct|i accept|i do|that'?s fine|ok|okay|absolutely|it is|definitely)\b/.test(head);
  if (no) return false;
  if (yes) return true;
  return null;
}

/** Spoken email → address: "john dot snow at yahoo dot com" → john.snow@yahoo.com */
export function spokenEmail(text: string): string | null {
  let t = text.toLowerCase().replace(/[,]/g, " ");
  t = t.replace(/\s+at\s+/g, "@").replace(/\s+dot\s+/g, ".").replace(/\s+(underscore)\s+/g, "_");
  t = t.replace(/\s+(dash|hyphen)\s+/g, "-");
  const m = /[a-z0-9._%+-]+(?:\s[a-z0-9._%+-]+)*@[a-z0-9.-]+\.[a-z]{2,}/.exec(t);
  if (!m) return null;
  return m[0].replace(/\s+/g, "");
}

/** Agent spell-back → address: "J O H N dot S N O W at Y A H O O dot C O M" → john.snow@yahoo.com */
export function spelledEmail(text: string): string | null {
  const m = /((?:(?<![\w'])[A-Za-z0-9]\b(?: as in \w+)?[\s,]*|\bdot\b\s*|\bunderscore\b\s*|\bdash\b\s*)+)\bat\b\s*((?:\b[A-Za-z0-9]\b[\s,]*|\bdot\b\s*|\w+\s*)+?)(?:\.|\?|$|\bis that)/i.exec(text);
  if (!m) return null;
  const part = (p: string) =>
    p.replace(/ as in \w+/gi, "").replace(/\bdot\b/gi, ".").replace(/\bunderscore\b/gi, "_").replace(/\bdash\b/gi, "-")
      .replace(/[\s,]+/g, "").toLowerCase();
  const local = part(m[1]);
  const domain = part(m[2]).replace(/\.$/, "");
  return local && /\.[a-z]{2,}$/.test(domain) ? `${local}@${domain}` : null;
}

/** "Thanks, Hank Hill." → "Hank Hill" (the agent repeats the caller's name back). */
export function echoedName(text: string): string | null {
  const m = /\b[Tt]hanks?,?\s+([A-Z][\w'-]*(?:\s+[A-Z][\w'-]*){0,2})\s*[.!]/.exec(text);
  return m && !/^(you|for)$/i.test(m[1]) ? m[1] : null;
}

/** The agent's echo is reliable but may be first-name only; keep the caller's fuller version when it starts the same. */
function pickName(echo: string | null, said: string | null): string | null {
  const s = said?.replace(/[.,]/g, " ").replace(/\s+/g, " ").trim() ?? null;
  if (!echo) return s;
  if (s && s.toLowerCase().startsWith(echo.toLowerCase()) && s.split(" ").length <= 4) return s;
  return echo;
}

const DECLINED = /\b(rather not|don'?t (have|want)|no thanks|you (already )?have (it|my)|skip|prefer not)\b/i;

function clean(s: string): string {
  return s.replace(/\s+/g, " ").replace(/^[\s,.]+|[\s,.]+$/g, "").trim();
}

export function basicExtract(transcript: string, agentExt: string): CallDetails {
  const turns = parseTurns(transcript, agentExt);
  const answers: Partial<Record<Field, string>> = {};
  let current: Field | null = null;
  let transfer = false;
  let changedToEmergency = false;
  let nameEcho: string | null = null;
  let numberEcho: string | null = null;
  let emailEcho: string | null = null;
  let pending: "number" | "email" | null = null; // a read-back waiting for the caller's yes
  let pendingValue: string | null = null;

  for (const turn of turns) {
    if (turn.agent) {
      if (!nameEcho && answers.name !== undefined) nameEcho = echoedName(turn.text);
      const digits = turn.text.replace(/\D/g, "");
      if (/is that (right|correct)/i.test(turn.text) && digits.length >= 10 && !/@|\bat\b/i.test(turn.text)) {
        pending = "number";
        pendingValue = digits.slice(-10);
      } else if (/is that (right|correct)/i.test(turn.text) && spelledEmail(turn.text)) {
        pending = "email";
        pendingValue = spelledEmail(turn.text);
      } else {
        pending = null;
      }
      current = lastQuestion(turn.text);
      if (/\b(connecting you|transfer(ring)? you)\b/i.test(turn.text)) transfer = true;
      continue;
    }
    if (/\b(this is|it'?s|it is) (actually )?an emergency\b|\bactually,? (this is )?an emergency\b/i.test(turn.text)) {
      changedToEmergency = true;
    }
    if (pending && yesNo(turn.text) === true) {
      if (pending === "number") numberEcho = pendingValue;
      else emailEcho = pendingValue;
    }
    pending = null;
    if (current) answers[current] = answers[current] ? `${answers[current]} ${turn.text}` : turn.text;
  }

  const get = (f: Field) => (answers[f] ? clean(answers[f]!) : null);

  // Callback: the number the caller confirmed when the agent read it back; else the digits they said
  // (callers often start the number in their company answer).
  const cbRaw = get("callback");
  const companyRaw = get("company");
  const said = cbRaw && !DECLINED.test(cbRaw) ? `${companyRaw ?? ""} ${cbRaw}`.replace(/\D/g, "") : "";
  const digits = numberEcho ?? (said.length > 10 ? said.slice(0, 10) : said);
  // Email: only if the caller actually said one; prefer the agent's confirmed spell-back.
  const emailRaw = get("email");
  const callerGaveEmail = !!emailRaw && !DECLINED.test(emailRaw) && /\bat\b|@/i.test(emailRaw);
  const email = callerGaveEmail ? (emailEcho ?? spokenEmail(emailRaw!)) : null;

  const emergencyAnswer = get("emergency");
  const emergency = changedToEmergency || (emergencyAnswer ? yesNo(emergencyAnswer) === true : false);
  const rateAnswer = get("rate");
  const rate = rateAnswer ? yesNo(rateAnswer) : null;

  // "Actually, it is an emergency. Server is down." → "Server is down." (the Emergency line records the change).
  const problem = (get("problem") ?? "")
    .replace(/^(actually,?\s*)?(this|it)\s*(is|'s)\s*(actually\s*)?an emergency[.,!]?\s*/i, "")
    .replace(/^actually,?\s*/i, "")
    .trim();
  const notesAnswer = get("notes");
  // "No" / "No, that's it" means nothing to add; a longer answer is a note even if it starts with "no".
  const notes =
    notesAnswer && !(yesNo(notesAnswer) === false && notesAnswer.split(/\s+/).length <= 5) ? notesAnswer : null;
  const callerSaid = turns.some((t) => !t.agent && t.text.length > 0);

  return {
    title: (problem || "After-hours call").slice(0, 80),
    caller_name: pickName(nameEcho, get("name")),
    company: companyRaw ? clean(companyRaw.replace(/[\d\s]{3,}$/, "")) || null : null,
    callback_number: digits.length >= 7 ? digits : null,
    email,
    problem: problem || "(not captured, see the recording)",
    who_or_what_affected: null,
    device_or_system: null,
    when_started: null,
    error_message: null,
    best_callback_time: null,
    emergency_requested: emergency,
    rate_accepted: emergency ? rate : null,
    transfer_attempted: transfer,
    spam_or_wrong_number: !callerSaid,
    notes,
  };
}
