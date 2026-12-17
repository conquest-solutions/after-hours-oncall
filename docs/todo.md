# After-hours replacement: remaining to-dos (paused 2026-12-14)

Live today: the AI agent (ext 8100, prompt v8.5) is reachable only on the test number 770-299-4626. The ticket/Slack Worker
is live (every minute). Real after-hours calls still go to the answering service through ext 5000.

## 1. Housekeeping (Joe)
- [ ] Move or close test tickets #282132 and #282136 (filed under "After-Hours – Unmatched Caller"). Close the other test tickets from 2026-12-14 too.
- [x] Turn the 3CX admin IP restriction back on (done 2026-12-14).
      Back on again 2026-12-17 (it had been off for testing). The Worker still reaches 3CX; a Claude session
      in the cloud connects from Anthropic's range (160.79.104.0/21, seen 160.79.106.x); 160.79.106.0/24 whitelisted
      2026-12-17 so changes from chat work. Remove it later if you'd rather only open it when needed.
- [ ] Rotate the 3CX `anservice` API secret and regenerate the Slack webhook (both were pasted in chat). Update the Worker secrets
      `PBX_CLIENT_SECRET` and `SLACK_WEBHOOK_URL` afterwards. Don't delete `anservice`: the Worker uses it.

## 2. Remaining agent tests (call 770-299-4626)
Tested 2026-12-16 (6 calls + 8101): answered/unanswered emergency, declined rate, silence, asking for a person,
overnight (via the `prompt:force` override), 8101 → Matt's cell. Fixes went in the same day.
Test calls (on 770-299-4626, or dialed from a 3CX extension) are tagged "TEST CALL" in Slack and "TEST –" in the ticket
title. They go to a separate test channel once the Worker secret `SLACK_TEST_WEBHOOK_URL` is set (a Slack incoming
webhook for that channel); until then they post in the on-call channel with @channel shown as text (no ping).

- [x] Emergency, then decline the rate: it asks "anything else to note" before the goodbye.
- [ ] Unanswered emergency (accept the rate, don't answer 3000): the agent takes the call back. Slack `@channel` about 3–4 min after.
      2026-12-16: ticket + Slack worked, but 3000's voicemail picked up, so "the agent takes the call back" is untested until 5000 (no voicemail) is in place.
- [x] Silence after the greeting.
- [x] "Someone is hurt": 2026-12-16 the agent now says "please call 911 right away" and carries on (no "hang up").
- [x] Asking for a person ("Can I talk to Matt?"): takes a message, shares no staff names.

## 3. On-call sync (Worker reads the Conquest Hub)
- [x] 2026-12-15: the schedule comes from the Hub (hub.csatlanta.com/field/on-call), read every 10 min (`worker/src/hub.ts`).
      The Google Sheet and its Apps Script are retired; POST /schedule accepts and ignores the old script (200) so its watchdog stays quiet. Friday 5–9 PM and holidays handled.
- [ ] 2027 shifts need adding in the Hub (none yet). Only warned about on the day, by design.
- [x] SCHEDULE_TOKEN Worker secret deleted (2026-12-15).
- [x] Delete the Apps Script triggers on the sheet (Extensions → Apps Script → Triggers). Joe's Google login only. Done 2026-12-17.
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
      end (e.g. Sun 9 PM), not every night. Safe only because overnight the AI agent doesn't transfer: build overnight mode before cutover.
      Now: look-only. The shift-start Slack note lists what the sync would change; nothing in 3CX changes until approved.

## 4. Decisions still open
- [ ] Rotate HUB_API_KEY (it was pasted in chat): new key straight into Cloudflare, then `POST /schedule/sync` to check.
- [x] Health monitor: checks every 5 min (keys, ring group, Hub schedule, today's shift, sweep); Slack alert after 3 failures in a row (blips stay quiet), 2-h reminders, recovery notes; Accelo ticket if Slack fails.
- [x] Slack note at each shift start: who's on call and who ring group 8010 actually rings (flags a mismatch until the sync is built).
- [x] Shift hours: Fri 5–9 PM, Sat/Sun/holidays 9 AM–9 PM (on-call tech); weeknights 5–9 PM → 8006. Moved 2026-12-17
      from 10 PM / 8 AM to match the published on-call hours (evenings until 9 PM, weekends 9 AM–9 PM).
- [x] Overnight 9 PM–8 AM (9 AM on Saturdays, Sundays and holidays): nobody is rung. The AI promises a callback "in the morning" (no time). Urgent ticket,
      Slack @channel, reminder at 8 AM (9 AM on weekends and holidays). See design.md "Overnight emergencies".
- [x] Overnight rate: ask only when the morning callback is on a Saturday, Sunday or holiday (Fri/Sat/pre-holiday nights).
- [x] Built 2026-12-15: the Worker swaps the agent's prompt, greeting and Interrupt rule at 9 PM / 8 AM ET (9 AM on off days); "overnight emergency"
      outcome (Emergency / Urgent, Slack @channel); 8 AM reminder of overnight emergencies still open; "ai-prompt" health check.
- [x] Test the overnight prompt on 770-299-4626 after 10 PM (now 9 PM) (checklist in docs/ai-agent/instructions-overnight.md).
- [ ] Paging for an unanswered emergency beyond Slack `@channel` (no mobiles today).
- [x] What ends queue 8006: kept as Matt Teli's cell (678-770-6393). The Worker treats it as unanswered (@channel) and notes "Sent to Matt Teli's cell" (2026-12-15).
- [ ] Business-hours overflow (decided 2026-12-15): a second AI agent behind 8003 IT Helpdesk's "On break" route only
      (today that route forwards to 770-578-5011). Queue timeout unchanged. Prompt: `docs/ai-agent/instructions-business.md`.
      [x] 2026-12-16: agent 8101 + hand-off ext 5001 (→ Matt Teli's cell) created; 8101 blocked from dialing out; Worker
      `OVERFLOW_AGENT_EXT: "8101"` deployed. No live call flow changed: nothing routes to 8101 yet.
      [x] 2026-12-16: first test said "the general manager isn't available" and didn't transfer. 3CX's
      "check status before transfer" saw no phone registered on 5001 (it only forwards to the cell). Turned it off on 8101.
      [x] Test by dialing 8101 from a 3CX app/desk phone (ticket + Slack say "help desk overflow").
      [ ] Go-live (needs approval): set 8003 BreakRoute → 8101 (today → 770-578-5011).
      Needs its own replacement.

## 5. Cutover (needs approval, after hours)
- [ ] **Ext 5000 is live until cutover** (found 2026-12-17): 8007 option 1 → voicemail 5000 (emailed to support@);
      option 2 → 8008 → ext 5000 → answering service 770-578-5011. Rename it, turn off its voicemail or change its routes only
      in the same window as the 8002 switch, or use a new hand-off extension (e.g. 5002 "On-Call Technician" → 8010) and leave
      5000 as the rollback path. The rehearsal on the test number was skipped (2026-12-17), so the first night is the first
      end-to-end run of transfer → 8010 → 8006 → Matt's cell and "the agent takes the call back": watch it.
- [ ] Slack: during testing every Worker post goes to #github-after-hours-oncall (SLACK_WEBHOOK_URL changed 2026-12-16).
      Before go-live, put the on-call channel's webhook back in `SLACK_WEBHOOK_URL` (paste it straight into Cloudflare) so
      emergency @channel alerts reach the techs and managers. Remove the old webhook pasted in chat.
- [ ] AI agent fallback (Options → AI unavailable): 8007 → ring group 8010 (decided 2026-12-15), once the on-call sync keeps 8010's
      members current. Then the answering service can be cancelled. The Worker already posts Slack @channel for every call
      the agent didn't answer (caller, time, where 3CX sent it; no ticket is made for those).
- [ ] 8002's after-hours route → AI agent 8100 (the fallback stays 8007).
- [ ] AI agent "Assistant For" → ext 5000 (it's 3000 for testing).
- [ ] Same time: turn off 8100's `CheckStatusBeforeTransfer` (API; it's on). 5000 has no phone registered, so with the
      check on the agent says "isn't available" and never transfers (found on 8101, 2026-12-16).
- [ ] Rename ext 5000 "On-Call Technician" (first "On-Call", last "Technician"), so the 3CX transfer line names no staff.
- [ ] Ext 5000's routes: never voicemail.
- [ ] Watch the first night's calls, tickets and Slack posts. Then cancel the answering service (770-578-5011).

## 6. Nice to have
- [ ] Turn on recording for the on-call queues.
- [ ] Optional Anthropic API key for better transcript reading (the Worker uses it automatically if the secret is set).
