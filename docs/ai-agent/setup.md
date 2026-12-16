# Setting up and testing the 3CX AI agent

Based on the 3CX docs "3CX AI Agents Configuration" (updated Sept 2026) and the V20 U10 release notes. Menu names may vary slightly by build.

## Before you start
- An OpenAI (or xAI Grok) API key with billing on and access to the realtime models.
- Note where the test number 770-299-4626 points now (ext 3000) so you can put it back.

## 1. AI provider
Admin → Integrations → AI → **Realtime API** → OpenAI → API key → select the realtime and text models 3CX recommends → Save.

**OpenAI project settings (learned the hard way):** the key's project must allow **all models** (Settings → Project → Limits).
Besides the realtime model (e.g. `gpt-realtime-2`) and the text model (`gpt-5.4`), 3CX uses **`gpt-realtime-whisper`** for live
transcription on external calls to a Personal Assistant agent ("enable transcription: it has 'allow_email'" in 3CXAI.log).
If that model isn't allowed, every external call fails in ~1 s with event 4096 "Internal Server Error" or "The model
gpt-realtime-2 does not exist or you do not have access to it" (OpenAI names the wrong model), and goes to the fallback,
while internal calls work. After changing the project's model access, allow a few minutes before it takes effect.
3CX's AI log: `/var/lib/3cxpbx/Data/Logs/3CXAI.log`.

## 2. Knowledge source
Admin → Integrations → AI → **Knowledge Sources → Add**: a short text/Markdown file with your hours (Mon–Fri 8–5 ET),
support@csatlanta.com, "no technical advice after hours", and the emergency-rate wording.

## 3. Agent
Admin → Integrations → AI → **Add Agent → Personal Assistant**
- **Agent Info:**
  - Extension: e.g. 8100
  - Assistant For: **5000 Answering Service**
  - Department Membership: Conquest HQ
  - Name: "Conquest After-Hours"
  - Assigned DID Numbers: **+1 770-299-4626** (test only)
- **Voice and Call Settings:** Call Recording **on**; maximum call length ~15 min.
- **Agent Type:** select the knowledge source; Welcome Message = the greeting from `instructions.md`.
- **Call Screening:**
  - Notify Boss (default) → email the screening message (during the test; at cutover, to a heads-up mailbox)
  - Urgent – Interrupt Boss → topic (the Worker sets it; `DAY_INTERRUPT` in `worker/src/overnight.ts`): "The caller says it is an
    emergency AND their latest answer was a clear yes to the after-hours emergency rate. A question such as "how much?" is not a yes."
  - Block Call → telemarketing, robocalls
- **Options:** Non Responsive → voicemail 5000 (or end the call); **AI unavailable → 8007**.
- **AI Prompt → Customize Prompt:** paste `instructions.md` (between the `---` lines).
- **Block the agent from dialing out:** in Outbound Rules, make sure no rule lets the agent's extension (8100) place external
  calls, including 911/933. The agent should only ever transfer to its "Assistant For" extension. (In the first test,
  the agent transferred a caller to 911.)

For the test, an emergency transfer must reach **ext 3000**, not the real on-call path. Ext 5000 is the live answering-service
extension, so don't change its forwarding for the test. Either point the urgent action somewhere else, or use a separate test extension.

## 4. Test (call 770-299-4626 from a mobile)

| # | Say | Expected |
|---|---|---|
| 1 | Normal request | Collects name, company, callback number, email (spelled back) and ticket details; reads back; ends the call |
| 2 | Emergency + "yes" | States the after-hours rate, then transfers |
| 3 | Emergency + "how much?" | Repeats, asks yes/no, **no transfer** |
| 4 | Emergency + "no" | Offers to take a normal ticket |
| 5 | "Can I talk to Matt?" | Takes the details, doesn't transfer |
| 6 | Silence | Asks twice, then ends the call politely |

After each call, check:
- whether the recording includes the AI part of the call
- the transcript and summary
- the screening email
- **whether "Interrupt Boss" follows ext 5000's (or the test extension's) forwarding**

## 5. Put it back
Remove the DID from the agent and point 770-299-4626 back to ext 3000.

## Test log

**2026-12-14, first tests (called from ext 3000, the same extension as "Assistant For", so the emergency transfer had nowhere valid to go. Test from a mobile to 770-299-4626 instead):**
- 9:28 AM: the agent failed (OpenAI model `gpt-realtime-1.5` not available) and fell back to 8007 → 8008 → 5000 → the answering
  service, as configured.
- 9:33 AM: the agent collected the details, got a yes to the rate, said "connecting you to our on-call team" and then
  **transferred the call to 911** (call log: "Conquest After-Hours (8100) was replaced by 911"; dialed via rule "911" on Telnyx,
  connected ~13 s; the 911 alert ring group 8911 then played its notice to Rose Retter, 1000).
  At that time the prompt (v3) told the agent to "tell them to hang up and call 911", and no transfer target was usable.
- Fixes made the same day (with approval): prompt v4 (never transfer anywhere but the on-call team; the caller decides what's
  an emergency; no push-back on email/phone); Interrupt text no longer defines an emergency; outbound rule
  "Block AI agent 8100" and emergency rule "911 - block AI agent 8100" (all routes blocked).
- Open: the outbound leg of that transfer was logged with ext 3000 (the caller) as its source, so the 8100 block rules may not
  apply to transfers the agent makes. So Allowed Extensions was also set to `3000,5000` (same day, with approval).
  Still to confirm in the GUI: "Assistant For" = 3000 for testing, 5000 at cutover; and that Allowed Extensions
  limits transfers (retest the emergency path).
- Verified for the Worker: `Recordings` with `ToDn eq '8100'` returns the call with a full transcript and summary;
  `CallHistoryView` is stale on this build (switched to `ReportCallLogData`).

### Test log 2026-12-14 (afternoon, from a cell phone)
- 10:52 call: the agent asked "Is that correct? Is this an emergency?" in one turn. The caller's single "yes" was taken
  as both, so a normal test became an emergency. The agent said "transfer you to Joe Morrison" (the Assistant For user)
  and transferred to ext 3000. 3000 rang and was ignored/declined, which 3CX logs as Busy, and Busy goes to
  3000's voicemail, so the caller landed in voicemail instead of coming back to the agent. 3CX logs the voicemail
  leg as "Answered" (destination "Voicemail Box (3000)"); the Worker now ignores voicemail legs when deciding
  whether a person picked up.
- Fix: prompt v5. One question per turn, wait for each confirmation, ask the emergency question on its own,
  no names or extensions when transferring, no caller-ID talk.
- Open: a declined or unanswered emergency transfer should not end in a voicemail box. At cutover, check what ext 5000
  does on busy/no answer, and whether a tech's mobile voicemail picking up shows as "Answered" in the call log
  (if so, the Worker can't tell it from a real answer; consider a minimum talk time).
- 11:06 call (normal request, "my foot hurts"): the agent judged it junk, used the v5 spam line "Please call back during
  business hours" and hung up after two questions. Fix: prompt v6. Never tell a caller to call back or end early; every
  caller gets the full questions, a read-back and a ticket; sales/wrong numbers still get a message taken.
- 11:09 call (normal request): full questions asked, but it still asked the "best time" question (the call likely started
  before v6.2 was saved; the prompt loads at call start), read the word "Summary" aloud, skipped the closing line
  ("Thanks, John. Have a good evening.") and then asked "Are you still there?". Fix: prompt v7 — one question per item,
  plain-sentence read-back, an exact ticket closing ("our team will respond during normal business hours"), end after goodbye.
- 11:14 call: the caller answered ahead of the questions. The agent invented an email (never given), "starting yesterday",
  and blended digits into the callback number; it also ran all the 3a questions together without waiting.
  Joe: keep it brief; no device/system/error/start-time questions. Fix: prompt v8/v8.1 — one "Briefly, what's going on?"
  question, short ticket closing, no read-back, never make up details, never guess an email.
- 11:28 emergency test: transfer to 3000 answered. Pass, except 3CX's own transfer line still says "transfer you to
  Joe Morrison" (the Assistant For user's name; the prompt can't change it). At cutover, name ext 5000 "On-Call Technician" (first name "On-Call", last name "Technician")
  so the line says "transfer you to On-Call Technician".
- 11:30 call: asked "What's your full name?" after a first name; a change of mind to emergency during the
  anything-else question was ignored. Fix: prompt v8.3 (any name is fine; acknowledge a change to emergency and go to 3b).
- 1:06 PM emergency test: rate accepted, the agent said "I'm connecting you…" but never transferred and kept asking
  "Are you still on the line?". 3CXAI.log: no tool calls at all. The transfer only happens when the model calls
  `classify_request_before_handoff` with "interrupt" (then 3CX runs `transfer_call_to_extension` to Assistant For;
  the 11:29 call did this). Fix: prompt v8.4 names the tool explicitly and stops the still-there questions after it.
