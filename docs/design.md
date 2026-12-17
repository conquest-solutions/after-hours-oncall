# Design: After-Hours AI Answering and On-Call Routing (Phase 1)

PBX: `csatlanta.ga.3cx.us` (3CX V20 U10A, AI Edition, our Lightsail server). Trunk: Telnyx. Tickets: Accelo.
Replaces the outside answering service (770-578-5011).
**TrashTastic (department GRP0000, queue 9002, Smith AI, Twilio) is out of scope. Don't touch it.**

## Pieces

| Piece | Where | Does |
|---|---|---|
| AI agent **"Conquest After-Hours"** (Personal Assistant, Assistant For = ext 5000) | 3CX | Answers after-hours calls, collects details, gets the emergency-rate yes, transfers emergencies |
| Ext **5000** "Answering Service" (rename "On-Call Technician" at cutover) | 3CX | Hand-off point. Forwards to ring group "On-Call" (weekend/holiday shift) or 8006 (weeknight), set by the Worker |
| Ring group **8010 "On-Call"** (created 2026-12-14, Id 291) | 3CX | Two members, set by the Worker: the on-call help desk tech and the on-call field tech (decided 2026-12-15), both ringing at once on their 3CX apps. 60 s, no answer → 8006. Never a member's voicemail |
| Queue **8006** On-Call Management | 3CX | **As configured today**: Hunt Matt Teli 1200 → Ben Johnson 2000 → Matt Retter 2002 → Rose Retter 1000, 25 s each, max wait 85 s, then Matt Teli's mobile |
| **Conquest Hub on-call schedule** (hub.csatlanta.com/field/on-call; replaced the Google Sheet 2026-12-15) | Hub | Source of truth. Each shift (Weekend, holidays) has a start/end date and two people: the help desk tech and the field tech. The Worker reads it every 10 min with an API key (HUB_API_KEY) and maps names to extensions by first name (help desk: Joe W 3002, Tim 3003, Charles 3004, Patrick 3006, Tom/Thomas 3001, Dylan 3007; field: Peter 1007, Jeremiah 1004, Lou 1005, Julian 1010, Brandon 1012, Armando 1002). Both are rung |
| **Cloudflare Worker** `after-hours` | Cloudflare | Cron: on-call sync and status check, ticket sweep, paging for unanswered emergencies |
| **Accelo API** | Accelo | Tickets under the matched contact and company |
| **Telnyx API** | Telnyx | SMS and voice paging |

Queue 8005 isn't used for routing anymore. It stays as it is for rollback while the answering service is still connected.

## Call flow

```
Caller → 770-953-2500 → 8002 main menu
  │ business hours → unchanged (8003 IT Helpdesk etc.)
  │ after hours / weekend / holiday (3CX office hours + holiday list)
  ▼
AI agent "Conquest After-Hours"   (recorded; greeting says "this call is recorded")
  1. Name, company, callback number, email (spelled back)
  2. "Is this an emergency that can't wait until the next business day?"
  │  (silence: asks twice, then ends the call politely; silence never counts as an emergency)
  ├─ NO ─▶ ticket details: problem, who/what/where is affected, device/system, when it started, error, best callback time
  │        read back summary → "help desk will follow up next business day" → end call
  │        ▶ TICKET: Remote Support – Help Desk / Medium
  │
  └─ YES ─▶ quick details (problem, who/where, which system)
           "Please note any emergency services provided will be billed at our after-hours rate. Do you accept?"
           ├─ not a clear yes → ask once more → still no → NO path
           └─ YES ─▶ "connecting you to our on-call team" → Urgent: Interrupt Boss → ext 5000
                     │
                     │ OVERNIGHT 9 PM–8 AM, 9 AM on off days (2026-12-17): nobody is rung, no transfer. The AI takes the
                     │ details and says the on-call team will call them back in the morning (no time promised).
                     │ ▶ TICKET Urgent + Slack @channel; reminder in Slack at 8 AM (see "Overnight emergencies")
                     ▼
              ext 5000 forwarding (set by the Worker):
                weekend/holiday shift → ring group 8010: help desk + field tech's 3CX apps (60 s, Ring All) → no answer/busy/declined → 8006
                weeknight             → 8006
                     ▼
              8006 managers (as configured) → Matt Teli's mobile
                     │
     answered ─▶ TICKET: Emergency Service / Urgent / "answered by X at hh:mm"
     not answered ─▶ TICKET: Emergency Service / Urgent / UNANSWERED + paging starts
```

## Worker logic (one Worker, cron every minute, dry run by default)

### 1. On-call sync and status check
- Reads the Hub on-call schedule every 10 minutes (GET /api/v1/field-service/schedule/on-call?from=&to=, a week back to
  ~13 months ahead) and saves it; a failed read keeps the last good copy. Techs only (decided 2026-12-14).
- **Shift hours (2026-12-17, matching the published on-call hours: "Evenings until 9:00 p.m. and Weekends 9:00 a.m. -
  9:00 p.m."):** Friday 5–9 PM (the tech from the following weekend's row); Saturday, Sunday and holidays 9 AM–9 PM.
  Outside those: weeknights 5–9 PM → 8006; 9 PM until 8 AM (9 AM on Saturdays, Sundays and holidays) → quiet hours.
- On a shift change it sets the **"On-Call" ring group** member to the tech's extension and points ext 5000 at it;
  off shift, ext 5000 → 8006. No mobile numbers are used (techs answer in the 3CX app).
- A weekend or holiday with nobody in the Hub: calls go to 8006. Warned about on the day only (decided 2026-12-15):
  the "schedule-today" health check (Fri–Sun and holidays) and the shift-start Slack note. No advance warnings.
- **Status check** at shift start, then every 5 min during live hours: if the on-call tech's 3CX status isn't **Available**, the Worker
  sets it to Available, saves the previous status, and texts the tech. It restores the previous status at shift end.
- Messages the tech at shift start. Alerts the managers if the next 48 h have no one scheduled or a sync fails.
- Logs every change.

### 2. Ticket sweep
- Reads 3CX call history for after-hours calls that went through the AI agent and have no ticket yet.
  Per call: caller ID, transcript, AI summary, recording link, call path (transferred? answered by whom?).
- **Extract** name, company, email, callback number, problem and "accepted emergency rate" from the transcript with an LLM call
  that returns strict JSON. The AI agent's read-back at the end of the call makes this reliable.
- **Classify:**
  - transferred to ext 5000 and answered → Emergency / answered
  - transferred, not answered → Emergency / UNANSWERED
  - otherwise → Non-emergency
  - caller hung up before giving any details → logged only (or a "missed after-hours call" ticket if the caller ID matches a contact)
- **Match the caller in Accelo** (first hit wins):
  1. callback number the caller said → contact phone/mobile (caller ID is never used)
  2. spoken email → contact email
  3. company name → Accelo company search, then name → contact; company only if the name is an exact match
  4. **Conquest Hub client registry** (added 2026-12-16; `worker/src/hubClients.ts`): `GET /api/v1/matching/companies`
     (same HUB_API_KEY, cached 6 h in KV) lists ~180 managed clients with every name each goes by in Accelo, IT Glue,
     NinjaOne, Slack, UniFi, M365 and the Hub, plus its Accelo company id. The spoken company is fuzzy-scored against
     all of them (word-by-word Jaro-Winkler, "three"→3, Inc/LLC/The ignored, street numbers must agree). Then:
     the caller's name at one of the top 3 clients → contact ("hub+name"); else one clear winner → company only ("hub",
     needs triage). Ambiguous names ("Playcore", "Peachtree") pick nobody. The ticket's "Matched via" line shows the alias
     and score.
  5. no match → placeholder company **"After-Hours – Unmatched Caller"**, tag `needs-triage`
- **Company matched (steps 3–4) but not the person** (decided 2026-12-16): the Worker adds the caller as a new Accelo
  contact at that company (name as given, callback number or caller ID, email if given) and puts the ticket on them.
  Without this Accelo puts the ticket on the company's default contact (a test ticket landed on a CBRE contact who never
  called). The ticket says "needs-triage: … added as a new contact … check it isn't a duplicate". Not done for test calls
  (no junk contacts at clients; the ticket says what a real call would do) or when no usable name was given. If Accelo
  refuses, the ticket notes it and falls back to the company's default contact.
- **Create the ticket.** One ticket per 3CX call: the Worker checks the call ID so it never creates two.

  | Case | Type | Priority |
  |---|---|---|
  | Emergency (answered or not) | Emergency Service (Remote Service) `18` | Urgent `1` |
  | Non-emergency | Remote Support – Help Desk `14` | Medium `3` |

  Description: AI summary, the details, "Caller accepted the after-hours emergency rate at hh:mm (recorded)",
  call path / who answered, recording link.

### 3. Paging for unanswered emergencies ("keep trying")
- For each UNANSWERED emergency ticket: SMS plus a Telnyx voice call (text-to-speech) to the on-call tech, then each manager in order,
  every 10 min. Outside quiet hours only.
- Stops when the Accelo ticket is assigned or its status changes, or someone replies `ACK`.

## Settings in 3CX (at cutover)
- AI agent: no DID of its own (8002's after-hours route reaches it). Call Recording on. Spam → End Call.
  AI unavailable → 8007 (today's menu). Non-responsive → end the call. Customize Prompt = `docs/ai-agent/instructions.md`.
  A call under 5 s with no transcript that went nowhere after the AI (pocket dial, instant hang-up) is ignored: no
  ticket, no Slack (decided 2026-12-16). A short call that 3CX passed on to the fallback still posts the "AI didn't answer" alert.
- Notify Boss email → a heads-up mailbox, **not** support@. The Worker creates the tickets, so there are no duplicates.
- Ext 5000: recording on (all calls); forwarding managed by the Worker. Every busy / no-answer / not-registered route
  goes on to 8006, never to a voicemail box.
- **No individual extension voicemail in the after-hours path.** A declined or ignored ring moves to the next person;
  the Worker treats a voicemail leg as not answered, and a short answered external leg (under ~20 s, likely a mobile's
  voicemail) as not answered too.
- Recording on for 8006 and every manager's and tech's extension (all calls). Today it's **off** on 8003/8005/8006.
- 8002 after-hours and holiday destination → the AI agent.

## Access the Worker needs (Worker secrets only, never in the repo)
- **3CX API client**, System Owner. The PBX admin whitelist caps tokens from non-whitelisted IPs at Receptionist
  (see `3cx-current-config.md`). Cloudflare's IPv4 ranges are already whitelisted; **add Cloudflare's IPv6 ranges** too.
- Conquest Hub API key (HUB_API_KEY, reads the on-call schedule)
- Accelo API service application
- Telnyx API key + messaging number
- LLM API key (extraction)

## Build and test order
1. Test the AI agent on 770-299-4626 with no code (`docs/ai-agent/setup.md`).
2. Worker: ticket sweep first (in dry run against test calls), then on-call sync and status check, then paging.
3. Run in parallel for one weekend: 8002 still goes to 8007 and the answering service; the Worker runs in dry run.
4. Cutover: 8002 after-hours → AI agent; ext 5000 forwarding handed to the Worker.
   Keep 8007 and the answering-service forward as a one-click rollback for 30 days, then cancel the answering service.

## Open
- [ ] **Business-hours overflow, decided 2026-12-15:** the only daytime path to the answering service is 8003 IT Helpdesk's
      "On break" route (BreakRoute → 770-578-5011). A full queue just loops 8003 → 8000 → 8003; that timeout stays as is.
      Replacement: a second AI agent (8101) on that break route, prompt `docs/ai-agent/instructions-business.md`
      ("our team is helping other customers"; same ticket details; emergencies transfer to the managers queue 8006,
      no rate). The Worker sweeps both agents when `OVERFLOW_AGENT_EXT` is set and labels these tickets and Slack posts
      "help desk overflow". The 3CX changes still need approval.
- [x] **Overnight (9 PM–8 AM ET; until 9 AM on off days), decided 2026-12-14, hours moved 2026-12-17:** nobody is woken up, any night. See "Overnight emergencies".
- [x] 8006's final step is Matt Teli's mobile (as configured), kept (decided 2026-12-15). 3CX can't tell him answering from
      his cell voicemail, so the Worker never counts an outside leg as answered: an emergency that ends there is "no one
      answered" (Urgent, Slack @channel), and the ticket and Slack post say it was sent to Matt Teli's cell (678-770-6393).
- [ ] Test: does "Interrupt Boss" follow ext 5000's forwarding? If not: a Receptionist agent with a Route-by-Topic rule → ext 5000.
- [ ] Test: does the AI recognize a call that was sent back to it (the "no one answered" path)?
- [ ] Add Cloudflare IPv6 ranges to the admin whitelist; then confirm a Worker gets a System Owner token.
- [ ] Create the Accelo placeholder company "After-Hours – Unmatched Caller".
- [x] Shift hours (2026-12-17, the published hours): Fri 5–9 PM; Sat/Sun/holidays 9 AM–9 PM; quiet hours 9 PM–8 AM (9 AM on off days).
- [ ] Fill in the missing 2026 rows (Jun 8–Aug 21).
- [x] Tech rotation and paired field tech come from the Hub (help desk + field tech both ring, 2026-12-15).
- [ ] Turn on recording for 8003/8005/8006 (8003 isn't part of this project; ask first).

## On-call readiness check (and fix)

Requested 2026-12-14. **Only during an on-call shift** (Fri 5–9 PM, Sat/Sun/holidays 9 AM–9 PM). Outside shifts the Worker
doesn't look. Every minute during a shift, the Worker reads both on-call techs' extensions (help desk and field, from the Hub) through the XAPI:

| Check | XAPI field | Must be | If not, the Worker |
|---|---|---|---|
| Ring group | 8010 "On-Call" members | exactly the two on-call techs (help desk + field) | sets the members |
| Status | `CurrentProfileName` | `Available` | sets the status to Available |
| App/phone online | `IsRegistered` | `true` | can't fix: Slack warning (the tech must open the 3CX app) |

- **No queue login check** (decided 2026-12-15). The ring group rings its members whether or not they're logged in to any
  queue, so queue login doesn't affect on-call calls.
- **Available for the whole shift:** the Worker checks every minute. If a tech switches to Away, DND, Out of office or a
  custom status during the shift, the Worker sets them back to Available. Slack gets one note per tech per shift
  ("Set Tim to Available for his on-call shift"), not one every minute.
- If a fix fails, or a tech's app isn't registered, Slack gets a warning, repeated every 30 minutes until it's fixed.
- Before going live: confirm the XAPI call that sets a user's status (V20 U10). Test it on ext 3000 first, with approval:
  it changes a user's live settings.
- Sample on 2026-12-14: 3001 was "Custom 1" and 3007 was "Custom 2". The Worker would set both to Available at shift start.
- Open: at the end of a shift, put the tech's status back the way it was, or leave it?

## Overnight emergencies (9 PM–8 AM ET; until 9 AM on Saturdays, Sundays and holidays)

Decided 2026-12-14: an emergency that comes in overnight doesn't ring anyone, any night of the week.
Hours moved 2026-12-17 to match the published on-call hours (evenings until 9 PM, weekends 9 AM–9 PM). The answering
service was instructed not to call anyone after 10 PM.

- **What the caller hears:** the normal intake, then "Is this an emergency?". On yes: "Briefly, what's going on?", then
  something like "I've marked this as an emergency. Our on-call team will call you back in the morning." Then the notes
  question and the goodbye. **No time is promised**, and the AI never says "8 AM".
- **No transfer:** the AI doesn't call the hand-off tool overnight.
- **How the AI knows it's overnight (built 2026-12-15):** 3CX gives the agent one prompt. Every minute the Worker checks which
  version should be live and, at 9 PM and in the morning (8 AM ET; 9 AM on Saturdays, Sundays and holidays), swaps three settings on ext 8100 together: the prompt, the greeting
  (FirstMessage) and the "Interrupt" transfer rule (overnight: "Never"), so 3CX can't transfer even on a yes to the rate.
  It reads the agent back to confirm. It never overwrites a prompt that isn't one of the repo's versions (a hand edit).
  A failed switch posts to Slack (once per 2 hours, retrying every minute); the 5-minute health check ("ai-prompt") also
  confirms the right version is live. `PROMPT_SWAP=off` stops the switching. The versions come from
  `docs/ai-agent/instructions.md` (day) and `instructions-overnight.md` (with/without the rate), built into
  `worker/src/prompts.generated.ts` by `node worker/scripts/build-prompts.mjs` (a test fails if they drift).
- **Ticket:** Emergency / Urgent, marked "overnight: call back in the morning".
- **Slack:** a post with `@channel` when the call comes in (anyone awake can act), and a reminder at 8 AM listing every
  overnight emergency still open.
- **Who calls back:** the 8 AM reminder (every day) goes to the channel. On weekends and holidays the on-call tech's shift
  starts at 9 AM; on weekdays the help desk opens at 8 AM. A weekend emergency between 8 and 9 AM gets its own @channel
  post but misses that morning's reminder.
- **Rate (decided 2026-12-14):** the AI asks the caller to accept the after-hours rate only when the morning callback falls on a
  Saturday, Sunday or holiday (Friday, Saturday and pre-holiday nights). Other nights the callback is in business hours, so no
  rate question. The Worker picks the right overnight version at 9 PM.

