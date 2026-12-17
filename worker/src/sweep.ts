import { reportFailure } from "./sentry";
import { Accelo } from "./accelo";
import { classify, ISSUE_TYPE, PRIORITY, type Classification } from "./classify";
import { isDryRun, isOverflow, num, slackUrlFor, testDids, type Env } from "./env";
import { extractCallDetails, type CallDetails } from "./extract";
import { basicExtract } from "./basic";
import { hubClients } from "./hubClients";
import { matchCaller, splitName } from "./match";
import { isTestCall, outsideLegs, Pbx, whoAnswered, type AgentRecording, type CallSegment } from "./pbx";
import { emergencyMessage, fallbackMessage, postSlack, testTag, type FallbackDest } from "./slack";
import { ticketBody, ticketTitle, type TicketInput } from "./ticket";
import { reportEvent, reportRaw, type SweepHealth } from "./health";
import { modeAt, recordOvernight } from "./overnight";
import { savedShifts } from "./shiftNotice";
import { easternTime } from "./phone";

export interface SweepResult {
  recordingId: number;
  action: "created" | "would_create" | "skipped" | "waiting" | "error";
  detail: string;
  ticketId?: string;
  /** Dry run only: the ticket and Slack post it would have made, kept for review. */
  preview?: { issue: unknown; slack: unknown };
  /** Set when the AI agent didn't start and 3CX sent the caller to the agent's fallback. */
  fallback?: { callerId: string | null; startedAt: string | null; agentExt: string; test?: boolean };
}

const KEEP = 30 * 24 * 3600; // remember handled calls for 30 days
/** The recording starts when the AI picks up, a few seconds after the call itself (its call-log row) started. */
const LOOKBACK_MS = 60_000;
const HANDOFF_MIN = 3; // minutes after the AI call ends before an emergency counts as unanswered

/**
 * Ticket sweep: every call the AI agent handled becomes one Accelo ticket.
 * Dry run (default) logs the ticket it would create and remembers the call
 * under a separate key, so turning DRY_RUN off later starts fresh.
 */
export async function sweep(env: Env, now = new Date()): Promise<SweepResult[]> {
  const dry = isDryRun(env);
  const prefix = dry ? "dry:" : "done:";

  const lock = await env.STATE.get("lock:sweep");
  if (lock) return [];
  await env.STATE.put("lock:sweep", now.toISOString(), { expirationTtl: 120 });

  const results: SweepResult[] = [];
  let failure: string | null = null;
  try {
    const pbx = new Pbx(env);
    const accelo = new Accelo(env);
    const since = new Date(now.getTime() - num(env.LOOKBACK_HOURS, 6) * 3600_000);
    const recordings = await pbx.agentRecordings(since);

    for (const rec of recordings) {
      if (await env.STATE.get(prefix + rec.Id)) continue;
      try {
        const r = await handle(env, pbx, accelo, rec, now, dry);
        results.push(r);
        if (r.action !== "waiting") {
          await env.STATE.put(prefix + rec.Id, JSON.stringify({ ...r, at: now.toISOString() }), { expirationTtl: KEEP });
        }
      } catch (e) {
        reportFailure("recording_failed");
        // Not remembered: the next run retries it.
        results.push({ recordingId: rec.Id, action: "error", detail: String(e) });
      }
    }
  } catch (e) {
    reportFailure("sweep_failed");
    failure = String(e);
  } finally {
    await env.STATE.delete("lock:sweep");
  }

  const health: SweepHealth = {
    at: now.toISOString(),
    ok: failure === null,
    ...(failure ? { error: failure } : {}),
    failed: results.filter((r) => r.action === "error").map((r) => ({ recordingId: r.recordingId, detail: r.detail.slice(0, 200) })),
  };
  await env.STATE.put("health:sweep", JSON.stringify(health));
  // The AI agent didn't start (3CX AI or OpenAI problem): 3CX sent the caller to the agent's fallback and no ticket
  // exists, so post @channel with the caller's number. Once per call (the call is then remembered as handled).
  const fallbacks = results.filter((r) => r.fallback);
  if (!dry && fallbacks.length) {
    const dests = new Map<string, FallbackDest | null>();
    for (const r of fallbacks) {
      const f = r.fallback!;
      if (!dests.has(f.agentExt)) dests.set(f.agentExt, await fallbackDest(env, f.agentExt));
      const text = fallbackMessage({ ...f, dest: dests.get(f.agentExt) ?? null }).text;
      if (f.test) await postSlack(slackUrlFor(env, true), { text: testTag(text, true, !!env.SLACK_TEST_WEBHOOK_URL) });
      else await reportRaw(env, text, "ai-fallback");
    }
  }

  for (const r of results) console.log(JSON.stringify({ job: "ticket-sweep", dry, ...r }));
  return results;
}

async function handle(
  env: Env,
  pbx: Pbx,
  accelo: Accelo,
  rec: AgentRecording,
  now: Date,
  dry: boolean,
): Promise<SweepResult> {
  if (!rec.EndTime) return { recordingId: rec.Id, action: "waiting", detail: "call still in progress" };

  const ended = new Date(rec.EndTime);
  const ageMin = (now.getTime() - ended.getTime()) / 60_000;
  const transcript = rec.Transcription?.trim() || null;
  // When the AI can't start, 3CX hands the call to the fallback (8007) within a second or two and the
  // recording has no transcript. That caller is on the old night path, so no ticket from here.
  const lengthS = rec.StartTime ? (ended.getTime() - new Date(rec.StartTime).getTime()) / 1000 : Infinity;
  if (!transcript && lengthS < 10) {
    const seg = rec.FromCallerNumber
      ? await pbx.segmentsFrom(
          rec.FromCallerNumber,
          new Date(new Date(rec.StartTime ?? rec.EndTime).getTime() - LOOKBACK_MS),
          new Date(ended.getTime() + 60_000),
        )
      : [];
    const agentExt = rec.ToDn ?? env.AI_AGENT_EXT;
    if (hungUpEarly(lengthS, seg, agentExt, new Date(rec.StartTime ?? rec.EndTime))) {
      return { recordingId: rec.Id, action: "skipped", detail: `caller hung up after ${lengthS.toFixed(1)} s (pocket dial / hang-up): ignored` };
    }
    return {
      recordingId: rec.Id,
      action: "skipped",
      detail: `agent didn't start (${lengthS.toFixed(1)} s, no transcript): fallback`,
      fallback: {
        callerId: rec.FromCallerNumber,
        startedAt: rec.StartTime,
        agentExt: rec.ToDn ?? env.AI_AGENT_EXT,
        test: isTestCall(seg, testDids(env)),
      },
    };
  }
  if (!transcript && ageMin < num(env.TRANSCRIPT_WAIT_MIN, 2)) {
    return { recordingId: rec.Id, action: "waiting", detail: "transcript not ready" };
  }

  // The hand-off to ext 5000 rings the tech and then the managers (up to ~2 min),
  // and starts as the AI segment ends. Look for an answer in the window after the call started.
  const started = new Date(rec.StartTime ?? rec.EndTime);
  const windowEnd = new Date(started.getTime() + num(env.ANSWER_WINDOW_MIN, 45) * 60_000);
  // Look back a minute so the AI's own row (which names the number dialed) is included: without it a call that was
  // never transferred wasn't recognized as a test call (2026-12-16). Answers and outside legs only count after the start.
  const all = rec.FromCallerNumber
    ? await pbx.segmentsFrom(rec.FromCallerNumber, new Date(started.getTime() - LOOKBACK_MS), windowEnd)
    : [];
  const segments = all.filter((g) => !g.StartTime || new Date(g.StartTime).getTime() >= started.getTime() - LOOKBACK_MS / 2);
  const sentOutside = outsideLegs(segments);
  const test = isTestCall(all, testDids(env));
  const overflow = isOverflow(env, rec.ToDn);
  const agentExt = overflow ? env.OVERFLOW_AGENT_EXT!.trim() : env.AI_AGENT_EXT;
  const answeredBy = whoAnswered(
    segments,
    agentExt,
    env.IGNORE_DNS.split(",").map((s) => s.trim()).filter(Boolean),
  );
  const answered = answeredBy !== null;

  let details: CallDetails | null = null;
  let cls: Classification;
  let overnightMorning: string | null = null;
  if (transcript) {
    // Claude when a key is set; otherwise the rule-based reader (no extra vendor).
    details = env.ANTHROPIC_API_KEY
      ? await extractCallDetails(env.ANTHROPIC_API_KEY, transcript, {
          startedAt: rec.StartTime,
        })
      : basicExtract(transcript, agentExt);
    if (overflow) {
      // Business-hours overflow agent: emergencies go to ext 5001 → Matt Teli's cell, with no rate question.
      cls = classify(details, answered, "business");
    } else {
      // Which agent version took the call: overnight versions never transfer.
      const at = await modeAt(env, new Date(rec.StartTime ?? rec.EndTime), await savedShifts(env));
      overnightMorning = at.morning;
      cls = classify(details, answered, at.mode === "day" ? null : { rate: at.mode === "overnight_rate" });
    }
    // Give the transfer time to ring through before calling it unanswered.
    if (cls.outcome === "emergency_unanswered" && details.transfer_attempted && ageMin < HANDOFF_MIN) {
      return { recordingId: rec.Id, action: "waiting", detail: "transfer may still be ringing" };
    }
  } else {
    // No transcript: open a normal ticket at High so someone listens to the recording.
    cls = { outcome: "non_emergency", issueType: ISSUE_TYPE.helpDesk, priority: PRIORITY.high, needsPaging: false };
  }

  if (cls.outcome === "spam") {
    return { recordingId: rec.Id, action: "skipped", detail: "spam or wrong number" };
  }

  const match = await matchCaller(
    accelo,
    {
      callbackNumber: details?.callback_number ?? null,
      email: details?.email ?? null,
      name: details?.caller_name ?? null,
      company: details?.company ?? null,
    },
    { companyId: env.ACCELO_PLACEHOLDER_COMPANY_ID, affiliationId: env.ACCELO_PLACEHOLDER_AFFILIATION_ID },
    details?.company ? await hubClients(env) : [],
  );
  if (!match.companyId) throw new Error("caller not matched and ACCELO_PLACEHOLDER_COMPANY_ID is not set");

  // Company found but not the person: add them as a new contact there, so Accelo doesn't put the ticket on the company's
  // default contact (decided 2026-12-16). Not for test calls (they'd add junk contacts to client companies) or dry runs.
  const person = splitName(details?.caller_name);
  if ((match.method === "company" || match.method === "hub") && !match.affiliationId && person) {
    if (test) match.newContact = "test";
    else if (!dry) {
      const key = `contact:${rec.Id}`; // a retried sweep reuses the contact instead of adding it twice
      try {
        let aff = await env.STATE.get(key);
        if (!aff) {
          const fromId = rec.FromCallerNumber?.replace(/\D/g, "") ?? "";
          aff = await accelo.createContact({
            companyId: match.companyId,
            first: person.first,
            last: person.last,
            phone: details?.callback_number ?? (fromId.length >= 10 ? fromId : null),
            email: details?.email ?? null,
            comments: `Added by the after-hours AI receptionist from a call on ${easternTime(rec.StartTime)} (3CX recording ${rec.Id}). Check for duplicates.`,
          });
          await env.STATE.put(key, aff, { expirationTtl: 30 * 24 * 3600 });
        }
        match.affiliationId = aff;
        match.contactName = `${person.first} ${person.last}`.trim();
        match.newContact = "created";
      } catch (e) {
        reportFailure("contact_failed");
        match.newContact = "failed";
        console.log(JSON.stringify({ job: "ticket-sweep", recordingId: rec.Id, contactError: String(e) }));
      }
    }
  }

  const input: TicketInput = {
    recordingId: rec.Id,
    startedAt: rec.StartTime,
    callerId: rec.FromCallerNumber,
    callerIdName: rec.FromDisplayName,
    details,
    summary: rec.Summary,
    extractedBy: env.ANTHROPIC_API_KEY ? "claude" : "basic",
    cls,
    match,
    pbxHost: env.PBX_HOST,
    overflow,
    sentOutside,
    test,
    answeredBy,
  };
  const issue = {
    title: ticketTitle(input),
    typeId: cls.issueType,
    priorityId: cls.priority,
    companyId: match.companyId,
    affiliationId: match.affiliationId,
    description: ticketBody(input),
  };
  const summary = `${cls.outcome} → ${match.companyName || match.companyId} via ${match.method}: ${issue.title}`;

  const alert = (ticketId: string | null) => {
    const m = emergencyMessage({
      cls,
      details,
      callerId: rec.FromCallerNumber,
      startedAt: rec.StartTime,
      match,
      overflow,
      sentOutside,
      answeredBy,
      ticketId,
      ticketUrl: ticketId ? `https://${env.ACCELO_DEPLOYMENT}.accelo.com/?action=view_issue&id=${ticketId}` : null,
    });
    return { text: testTag(m.text, test, !!env.SLACK_TEST_WEBHOOK_URL) };
  };

  if (dry) {
    console.log(JSON.stringify({ job: "ticket-sweep", dry: true, recordingId: rec.Id, wouldCreate: issue }));
    console.log(JSON.stringify({ job: "ticket-sweep", dry: true, recordingId: rec.Id, wouldPostSlack: alert(null) }));
    return {
      recordingId: rec.Id,
      action: "would_create",
      detail: summary,
      preview: { issue, slack: alert(null) },
    };
  }

  const ticketId = await accelo.createIssue(issue);
  let detail = summary;
  // Every after-hours agent call that makes a ticket goes to Slack (only an unanswered emergency pings @channel).
  // The ticket exists now; a Slack failure must not lead to a second ticket on the next run.
  try {
    if (!env.SLACK_WEBHOOK_URL) throw new Error("SLACK_WEBHOOK_URL is not set");
    await postSlack(slackUrlFor(env, test), alert(ticketId));
  } catch (e) {
    reportFailure("ticket_slack_failed");
    detail += ` (Slack alert failed: ${String(e)})`;
    await reportEvent(env, `Couldn't post the Slack alert for ticket #${ticketId}: ${String(e)}`);
  }
  if (cls.outcome === "emergency_overnight" && overnightMorning) {
    await recordOvernight(env, overnightMorning, {
      ticketId,
      title: issue.title,
      callback: details?.callback_number ?? rec.FromCallerNumber ?? null,
      test,
    });
  }
  return { recordingId: rec.Id, action: "created", detail, ticketId };
}

/** The agent's fallback destination as set in 3CX now (null if it can't be read). */
async function fallbackDest(env: Env, agentExt: string): Promise<FallbackDest | null> {
  try {
    const { settings } = await new Pbx(env).agent(agentExt);
    const fb = (settings as unknown as { AgentFallback?: { Number?: string; Name?: string } }).AgentFallback;
    return fb?.Number ? { number: fb.Number, name: fb.Name ?? null } : null;
  } catch {
    reportFailure("fallback_lookup_failed");
    return null;
  }
}

/** Calls shorter than this with nowhere else to go are pocket dials or instant hang-ups (decided 2026-12-16). */
export const MIN_CALL_S = 5;

/**
 * A pocket dial or instant hang-up: under MIN_CALL_S and the call never went anywhere after the AI. When the AI
 * fails to start, 3CX passes the caller on to the agent's fallback, which shows up as a later leg: that still alerts.
 */
export function hungUpEarly(lengthS: number, segments: CallSegment[], agentExt: string, started: Date): boolean {
  if (lengthS >= MIN_CALL_S) return false;
  const from = started.getTime() - 5_000;
  return !segments.some(
    (g) => g.DestinationDn && g.DestinationDn !== agentExt && (!g.StartTime || new Date(g.StartTime).getTime() >= from),
  );
}
