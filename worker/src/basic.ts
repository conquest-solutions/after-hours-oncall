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
  // Drop a leading yes/no ("Yes, s smith at ...").
  let t = text.toLowerCase().replace(/[,]/g, " ").replace(/^\s*(yes|yeah|yep|sure|ok(ay)?|it'?s|it is)\b\.?\s*/, "");
  t = t.replace(/\s+(underscore)\s+/g, "_").replace(/\s+(dash|hyphen)\s+/g, "-");
  const at = t.search(/\s+at\s+|@/);
  if (at < 0) return null;
  const m = /^(\s+at\s+|@)/.exec(t.slice(at))!;
  // Local part: the words just before "at" (spoken letters are joined: "s smith" → "ssmith").
  const DIGIT: Record<string, string> = {
    zero: "0", oh: "0", one: "1", two: "2", three: "3", four: "4", five: "5", six: "6", seven: "7", eight: "8", nine: "9",
    ten: "10", eleven: "11", twelve: "12", thirteen: "13", fourteen: "14", fifteen: "15", sixteen: "16", seventeen: "17",
    eighteen: "18", nineteen: "19", twenty: "20", thirty: "30", forty: "40", fifty: "50", sixty: "60", seventy: "70",
    eighty: "80", ninety: "90",
  };
  const localWords = t
    .slice(0, at)
    // Lead-ins aren't part of the address: "my email is", "it's", "email address is".
    .replace(/^.*?\b(?:e-?mail(?: address)?|address)(?: is|'s)?\s+/, "")
    .replace(/^\s*(?:it'?s|it is|that'?s|that is|sure|yes|yeah)\s+/, "")
    .replace(/\s+dot\s+/g, ".")
    .trim()
    .split(/\s+/)
    .map((w) => DIGIT[w] ?? w)
    .slice(-6);
  // Domain: everything up to the TLD, words joined ("smith farm supply dot com" → smithfarmsupply.com).
  const rest = t.slice(at + m[0].length).replace(/\s+dot\s+/g, ".").replace(/[.?!]+$/, "");
  const dm = /^([a-z0-9 -]+(?:\.[a-z0-9 -]+)*\.(?:com|net|org|us|edu|gov|biz|info|co|io|me))\b/.exec(rest.trim());
  if (!dm) return null;
  // All the words, joined: "j morrison three eleven" → jmorrison311.
  const local = localWords.join("").replace(/\.dot\./g, ".").replace(/\s+/g, "");
  const domain = dm[1].replace(/\s+/g, "");
  return local ? `${local.replace(/\s+dot\s+/g, ".")}@${domain}` : null;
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
const NOT_A_NAME = /\b(i|i'?m|my|name|is|this|it'?s|the|need|talk|speak|to|with|from|for|calling|can|you|hi|hello|yes|no)\b/i;

/** The caller's own words when they look like a name (the agent can mishear: "Joe Morrison" → "Thanks, Jim");
 *  else the name the agent said back. */
function pickName(echo: string | null, said: string | null): string | null {
  const s = said?.replace(/[.,]/g, " ").replace(/\s+/g, " ").trim() ?? null;
  if (s && s.split(" ").length <= 4 && /^[\p{L}' -]+$/u.test(s) && !NOT_A_NAME.test(s)) return s;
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
  const lastAnswer: Partial<Record<Field, string>> = {}; // yes/no questions go by the final answer ("How much?" … "Yes.")
  const lastTurn: Partial<Record<Field, string>> = {}; // the caller's latest answer to each question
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
    // A read-back is confirmed by "yes", or by the caller finishing the same digits ("…1 7 1 5").
    const saidDigits = turn.text.replace(/\D/g, "");
    const finishesNumber =
      pending === "number" && saidDigits.length >= 3 && !!pendingValue && pendingValue.endsWith(saidDigits) && yesNo(turn.text) !== false;
    if (pending && (yesNo(turn.text) === true || finishesNumber)) {
      if (pending === "number") numberEcho = pendingValue;
      else emailEcho = pendingValue;
    }
    pending = null;
    if (current) {
      answers[current] = answers[current] ? `${answers[current]} ${turn.text}` : turn.text;
      if (yesNo(turn.text) !== null || !lastAnswer[current]) lastAnswer[current] = turn.text;
      lastTurn[current] = turn.text;
    }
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
  // The caller's own words first (the agent's spell-back can mishear a letter: "s smith" → "f smith").
  const email = callerGaveEmail ? (spokenEmail(emailRaw!) ?? emailEcho) : null;

  // "Dark helmet, druidia" to the name question: name, then company. Use the second part as the
  // company when the company answer has no words in it (callers often say their number there instead).
  // The last answer to the name question: "I need to talk to Matt." … "Joe Morrison." → "Joe Morrison".
  const nameParts = clean(lastTurn.name ?? "").split(/\s*,\s*/).filter(Boolean);
  const nameSaid = nameParts.length ? nameParts[0] : null;
  const companySaid = companyRaw ? clean(companyRaw.replace(/[\d\s]{3,}$/, "")) : "";
  const company = (/[A-Za-z]/.test(companySaid)
    ? companySaid
    : nameParts.length > 1 ? clean(nameParts.slice(1).join(", ")) : null)
    // "Comcast Solutions. Yes" (confirming as they go) → "Comcast Solutions".
    ?.replace(/[\s.,]+(yes|yeah|yep|correct|right|that'?s right)[.!]?$/i, "") || null;

  const emergencyAnswer = lastAnswer.emergency ? clean(lastAnswer.emergency) : null;
  const emergency = changedToEmergency || (emergencyAnswer ? yesNo(emergencyAnswer) === true : false);
  const rateAnswer = lastAnswer.rate ? clean(lastAnswer.rate) : null;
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
    caller_name: pickName(nameEcho, nameSaid),
    company: company || null,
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
