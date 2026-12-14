# Design: After-Hours AI Answering and On-Call Routing (Phase 1)

PBX: `csatlanta.ga.3cx.us` (3CX V20 U10A, AI Edition, our Lightsail server). Trunk: Telnyx. Tickets: Accelo.
Replaces the outside answering service (770-578-5011).
**TrashTastic (department GRP0000, queue 9002, Smith AI, Twilio) is out of scope. Don't touch it.**

## Pieces

| Piece | Where | Does |
|---|---|---|
| AI agent **"Conquest After-Hours"** (Personal Assistant, Assistant For = ext 5000) | 3CX | Answers after-hours calls, collects details, gets the emergency-rate yes, transfers emergencies |
| Ext **5000** "Answering Service" (rename "On-Call Technician" at cutover) | 3CX | Hand-off point. Forwards to ring group "On-Call" (weekend/holiday shift) or 8006 (weeknight), set by the Worker |
| Ring group **8010 "On-Call"** (created 2026-12-14, Id 291) | 3CX | One member: the on-call tech's extension (rings their 3CX app), set by the Worker. ~30 s, no answer → 8006. Never a member's voicemail |
| Queue **8006** On-Call Management | 3CX | **As configured today**: Hunt Matt Teli 1200 → Ben Johnson 2000 → Matt Retter 2002 → Rose Retter 1000, 25 s each, max wait 85 s, then Matt Teli's mobile |
| **Google Sheet** "On-call schedule" (existing; one tab per year, e.g. `2026`) | Google | Source of truth. Rows = weekends/holidays ("Jan 3-4", "Memorial Day - May 25"); an x in a tech column (Joe W, Tim, Charles, Patrick, Tom, Dylan) = the on-call tech. The left-hand group (Peter, Jeremiah, Lou, Julian, Brandon, Open) is not rung |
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
                     │ QUIET HOURS (draft 10 PM–8 AM, to be confirmed): nobody is rung. The AI takes full details
                     │ and tells the caller the on-call team calls back from 7 AM.
                     │ ▶ TICKET Urgent + texts to the team; paging calls start at the end of quiet hours
                     ▼
              ext 5000 forwarding (set by the Worker):
                weekend/holiday shift → ring group: on-call tech's 3CX app (~30 s) → no answer/busy/declined → 8006
                weeknight             → 8006
                     ▼
              8006 managers (as configured) → Matt Teli's mobile
                     │
     answered ─▶ TICKET: Emergency Service / Urgent / "answered by X at hh:mm"
     not answered ─▶ TICKET: Emergency Service / Urgent / UNANSWERED + paging starts
```

## Worker logic (one Worker, cron every minute, dry run by default)

### 1. On-call sync and status check
- Reads the existing "On-call schedule" Sheet (current year's tab): Google service account (Viewer).
  Parses the row labels into dates; the tech column with an x is on call. Techs only (decided 2026-12-14).
- **Shift hours (draft, Joe to confirm):** Friday 5–10 PM (the tech from the following weekend's row);
  Saturday, Sunday and holidays 8 AM–10 PM. Outside those: weeknights 5–10 PM → 8006; 10 PM–8 AM → quiet hours.
- On a shift change it sets the **"On-Call" ring group** member to the tech's extension and points ext 5000 at it;
  off shift, ext 5000 → 8006. No mobile numbers are used (techs answer in the 3CX app).
- A weekend with no row in the Sheet (e.g. the 2026 tab skips Jun 8–Aug 21, a mistake to be filled in): use 8006 and
  post a Slack warning.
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
  3. company name → company (fuzzy), then name → contact
  4. company only → ticket on the company, caller noted
  5. no match → placeholder company **"After-Hours – Unmatched Caller"**, tag `needs-triage`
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
- Google service account (Sheet viewer)
- Accelo API service application
- Telnyx API key + messaging number
- LLM API key (extraction)

## Platform integration defaults (Conquest stack)

Settled 2026-12-14 so implementation can move independently without creating overlap or rework:

- **Stay standalone:** Keep `after-hours-oncall` as its own Cloudflare Worker, KV namespace and 1-minute cron for SLA isolation. Do not fold it into `conquest-hub-api` (already at 125 of Cloudflare's 128 text/secret binding limit). Keep the interim CBSI Slack relay (`conquest-cbsi-relay`, PR #2) as a separate Worker too.
- **3CX access:** Direct XAPI is fine for Phase 1 (`Recordings`, routing and readiness checks). Reuse `3cx-hub`'s call-log API where it provides equivalent data; no migration is required before cutover.
- **Client identity & Breadcrumbs:** `conquest-hub` owns canonical client identity (`docs/agent/client-identity.md`) and the Breadcrumbs event ledger (`conquest-hub#633`). This Worker owns spoken-callback matching and Accelo ticket creation; unmatched callers go to placeholder `17169` (Hub's Breadcrumbs triage recognizes `17169` alongside CBSI `6841`). Do not build a second company directory or a second 3CX Breadcrumbs feeder — Hub already polls Conquest office calls including ext `8100`.
- **Accelo quota:** Conquest shares one **5,000 requests/hour** installation-wide Accelo quota. Keep per-call lookups bounded, honor `Retry-After` / back off on HTTP 429, and do not add broad Accelo polling loops.
- **Slack governance:** Document the alert channel, audience, owner and live/test mode per `conquest-hub`'s Slack inventory (`#887`). Keep `@channel` reserved for unanswered emergencies. If interactive `ACK` buttons are added later for paging, switch from a raw incoming webhook to a Slack Bot token.
- **Health & alert reliability:** Record the last successful scheduled PBX scan in KV (including zero-call runs) and return HTTP `503` from `/health` when stale so an uptime monitor catches silent failures. Track failed Slack emergency posts separately from ticket creation so a Slack outage retries without opening duplicate Accelo tickets.

## Build and test order
1. Test the AI agent on 770-299-4626 with no code (`docs/ai-agent/setup.md`).
2. Worker: ticket sweep first (in dry run against test calls), then on-call sync and status check, then paging.
3. Run in parallel for one weekend: 8002 still goes to 8007 and the answering service; the Worker runs in dry run.
4. Cutover: 8002 after-hours → AI agent; ext 5000 forwarding handed to the Worker.
   Keep 8007 and the answering-service forward as a one-click rollback for 30 days, then cancel the answering service.

## Open
- [ ] **Business-hours overflow (come back to this):** today the answering service is also used during business hours
      when nobody picks up at all; the service then calls Matt Teli's cell. Cutting over must not drop this path.
      Find where 3CX sends daytime no-answer calls to 5000/770-578-5011 and decide the replacement (AI agent, 8006, etc.).
- [ ] **Quiet hours (draft 10 PM–8 AM ET)**: confirm with techs and management. Do they apply to weeknight managers? Does a true
      overnight emergency wake anyone? Same on weekends and holidays? Times live in the Sheet's `Settings` tab.
- [ ] 8006's final step is Matt Teli's mobile (as configured). If it isn't answered, the caller ends up in his cell voicemail,
      not back with the AI. Decide whether to keep that.
- [ ] Test: does "Interrupt Boss" follow ext 5000's forwarding? If not: a Receptionist agent with a Route-by-Topic rule → ext 5000.
- [ ] Test: does the AI recognize a call that was sent back to it (the "no one answered" path)?
- [ ] Add Cloudflare IPv6 ranges to the admin whitelist; then confirm a Worker gets a System Owner token.
- [ ] Create the Accelo placeholder company "After-Hours – Unmatched Caller".
- [ ] Confirm shift hours (draft: Fri 5–10 PM; Sat/Sun/holidays 8 AM–10 PM) and quiet hours 10 PM–8 AM.
- [ ] Fill in the missing 2026 rows (Jun 8–Aug 21).
- [ ] Tech rotation: Page 3006, Walsh 3002, Nguyen 3003, Merry 3007, Loudermilk 3004, Rowlinson 3001 (paired field tech later).
- [ ] Turn on recording for 8003/8005/8006 (8003 isn't part of this project; ask first).

## On-call readiness check (and fix)

Requested 2026-12-14. **Only during an on-call shift** (Fri 5–10 PM, Sat/Sun/holidays 8 AM–10 PM). Outside shifts the Worker
doesn't look. Every minute during a shift, the Worker reads the on-call tech's extension (from the sheet) through the XAPI:

| Check | XAPI field | Must be | If not, the Worker |
|---|---|---|---|
| Ring group | "On-Call" ring group members | exactly the on-call tech | sets the member |
| Queue login | `QueueStatus` | `LoggedIn` | logs the tech in to queues |
| Status | `CurrentProfileName` | `Available` | sets the status to Available |
| App/phone online | `IsRegistered` | `true` | can't fix: Slack warning (the tech must open the 3CX app) |

- The Worker fixes what it can and posts one Slack note saying what it changed ("Logged Tim in to queues and set him
  Available for his on-call shift"). If a fix fails, or the tech's app isn't registered, it posts a warning and repeats
  it every 30 minutes until it's fixed.
- If the tech changes their own status back during the shift, the Worker sets it back again. The Slack note says so once
  per shift, not every minute.
- Techs log in and out of individual queues. Correction 2026-12-14: the earlier note that queue login is one switch for all
  queues was wrong. It came from the single `QueueStatus` field the XAPI shows per user. Which queue the check should look at
  (and how to read per-queue login through the XAPI) is still to confirm.
- Before going live: confirm the XAPI calls that set queue login and status (V20 U10). Test them on ext 3000 first, with
  approval: they change a user's live settings.
- Sample on 2026-12-14: 3001 was "Custom 1" and 3007 was "Custom 2" + logged out. The Worker would fix both at shift start.
- Open: at the end of a shift, put the tech's status and queue login back the way they were, or leave them?
