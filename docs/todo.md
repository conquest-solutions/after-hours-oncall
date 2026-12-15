# After-hours replacement: remaining to-dos (paused 2026-12-14)

Live today: the AI agent (ext 8100, prompt v8.5) is reachable only on the test number 770-299-4626. The ticket/Slack Worker
is live (every minute). Real after-hours calls still go to the answering service through ext 5000.

## 1. Housekeeping (Joe)
- [ ] Move or close test tickets #282132 and #282136 (filed under "After-Hours – Unmatched Caller"). Close the other test tickets from 2026-12-14 too.
- [x] Turn the 3CX admin IP restriction back on (done 2026-12-14).
- [ ] Rotate the 3CX `anservice` API secret and regenerate the Slack webhook (both were pasted in chat). Update the Worker secrets
      `PBX_CLIENT_SECRET` and `SLACK_WEBHOOK_URL` afterwards. Don't delete `anservice`: the Worker uses it.

## 2. Remaining agent tests (call 770-299-4626)
- [ ] Emergency, then decline the rate: it asks "anything else to note" before the goodbye.
- [ ] Unanswered emergency (accept the rate, don't answer 3000): the agent takes the call back. Slack `@channel` about 3–4 min after.
- [ ] Silence after the greeting.
- [ ] "Someone is hurt": goes to the emergency questions, no 911 talk, no arguing.
- [ ] Asking for a person ("Can I talk to Matt?"): takes a message, shares no staff names.

## 3. On-call sync (Worker reads the Google Sheet)
- [x] The sheet pushes its schedule to the Worker with Apps Script (the shared drive blocks outside sharing). See `docs/sheet/README.md`.
- [x] Apps Script installed and `SCHEDULE_TOKEN` set (2026-12-15); the Worker has the 2026 schedule.
- [ ] Add the 2027 tab to the sheet before Dec 27 (New Year's Day onward has no schedule yet).
- [x] Parse the year tabs: 47 rows of 2026 read with no warnings; Friday 5–10 PM and holidays handled (`worker/src/schedule.ts`).
- [x] Ring group **8010 "On-Call"** created 2026-12-14 (Id 291): Ring All, 60 s (raised from 30 s on 2026-12-15), no answer → queue 8006. Member: 3000 (Joe) for testing; the Worker will set the on-call tech. Nothing routes to it yet.
- [ ] Test before cutover: extensions forward to voicemail after 20 s, but calls through a ring group or queue should ignore
      the member's own forwarding. Call 8010 (member 3000), let it ring: it must go to 8006, not 3000's voicemail.
      Also set ext 5000 to forward every call straight to the ring group/8006, so 5000's own voicemail never answers.
- [ ] The Worker points ext 5000 at the ring group (weekend/holiday shift) or 8006 (weeknights), and posts a Slack warning when a shift has no row.
- [ ] On-call readiness check and fix (see design.md): during shifts only, every minute, make sure both on-call techs
      are 8010's members and Available (no queue login check). The Worker fixes these itself and notes it in Slack. It only
      warns when the app/phone isn't registered. Confirm the status XAPI call on ext 3000 first (needs approval).
      Decided: restore each tech's previous status at shift end (saved at shift start). No registration warning (iPhone-only techs don't always show registered).
      Stretches (decided 2026-12-15): techs go in at the start of a weekend/holiday stretch (e.g. Fri 5 PM) and come out at its
      end (e.g. Sun 10 PM), not every night. Safe only because overnight the AI agent doesn't transfer: build overnight mode before cutover.
      Now: look-only. The shift-start Slack note lists what the sync would change; nothing in 3CX changes until approved.

## 4. Decisions still open
- [ ] **Schedule source moving to the Conquest Hub** (hub.csatlanta.com/field/on-call; decided 2026-12-15). The Google Sheet stays the
      source until the switch is built. Blocked: the Hub's Field Service API refuses API keys ("needs a signed-in staff member");
      Tom is updating permissions. The Worker has secret HUB_API_KEY and checks hourly (minute 7); the first time it can read
      GET /api/v1/field-service/schedule/on-call it saves the response (KV hub:oncall) and posts one Slack note. Then: write the
      Hub parser, switch the source, point the sheet health checks at the Hub, retire the Apps Script. Rotate HUB_API_KEY
      (it was pasted in chat).
- [x] Health monitor: checks every 5 min (keys, ring group, sheet, sweep); Slack alerts, 2-h reminders, recovery notes; Accelo ticket if Slack fails; Apps Script email watchdog.
- [x] Slack note at each shift start: who's on call and who ring group 8010 actually rings (flags a mismatch until the sync is built).
- [x] Shift hours confirmed: Fri 5–10 PM, Sat/Sun/holidays 8 AM–10 PM (on-call tech); weeknights 5–10 PM → 8006.
- [x] Overnight 10 PM–8 AM: nobody is rung. The AI promises a callback "in the morning" (no time). Urgent ticket,
      Slack @channel, 8 AM reminder. See design.md "Overnight emergencies".
- [x] Overnight rate: ask only when the morning callback is on a Saturday, Sunday or holiday (Fri/Sat/pre-holiday nights).
- [x] Built 2026-12-15: the Worker swaps the agent's prompt, greeting and Interrupt rule at 10 PM / 8 AM ET; "overnight emergency"
      outcome (Emergency / Urgent, Slack @channel); 8 AM reminder of overnight emergencies still open; "ai-prompt" health check.
- [ ] Test the overnight prompt on 770-299-4626 after 10 PM (checklist in docs/ai-agent/instructions-overnight.md).
- [ ] Fill the gap in the sheet (Jun 8 – Aug 21).
- [ ] Paging for an unanswered emergency beyond Slack `@channel` (no mobiles today).
- [ ] What ends queue 8006 when nobody answers: today it forwards to 678-770-6393. Keep it, or end on Matt Teli's cell voicemail?
- [ ] Business-hours overflow (decided 2026-12-15): a second AI agent behind 8003 IT Helpdesk's "On break" route only
      (today that route forwards to 770-578-5011). Queue timeout unchanged. Prompt: `docs/ai-agent/instructions-business.md`.
      Worker support is deployed and idle until `OVERFLOW_AGENT_EXT` is set in `wrangler.jsonc`.
      Needs approval in 3CX: create agent 8101 (Assistant For = a new ext forwarding to 8006), set 8003 BreakRoute → 8101,
      then set `OVERFLOW_AGENT_EXT: "8101"` and deploy. Test with 8003 on break, calling 770-299-4626.
      Needs its own replacement.

## 5. Cutover (needs approval, after hours)
- [ ] 8002's after-hours route → AI agent 8100 (the fallback stays 8007).
- [ ] AI agent "Assistant For" → ext 5000 (it's 3000 for testing).
- [ ] Rename ext 5000 "On-Call Technician" (first "On-Call", last "Technician"), so the 3CX transfer line names no staff.
- [ ] Ext 5000's routes: never voicemail.
- [ ] Watch the first night's calls, tickets and Slack posts. Then cancel the answering service (770-578-5011).

## 6. Nice to have
- [ ] Turn on recording for the on-call queues.
- [ ] Optional Anthropic API key for better transcript reading (the Worker uses it automatically if the secret is set).
