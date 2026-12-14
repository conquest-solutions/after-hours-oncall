# After-hours replacement: remaining to-dos

Live today: the AI agent (ext 8100, prompt v8.5) is reachable only on the test number 770-299-4626. The ticket/Slack Worker
is live (every minute). Real after-hours calls still go to the answering service through ext 5000.

---

## Pre-approved — Joe can proceed autonomously

No sign-off from Lance needed for engineering, testing, monitoring or dry-run automation below (keep the live-PBX change approval rule in `AGENTS.md`).

### 1. Housekeeping & security
- [ ] Move or close test tickets `#282130`, `#282132`, `#282135`, `#282136` (and any other 2026-12-14 test tickets).
- [x] Turn the 3CX admin IP restriction back on (done 2026-12-14).
- [ ] **Rotate secrets:** regenerate the 3CX `anservice` API secret and the Slack webhook (both were pasted in chat) and update Worker secrets `PBX_CLIENT_SECRET` and `SLACK_WEBHOOK_URL`. Don't delete `anservice`: the Worker uses it.

### 2. Worker reliability hardening (prioritize before cutover)
- [ ] **Scheduled sweep health (`503` on staleness):** persist the timestamp of the last successful scheduled PBX scan (including zero-call runs) in KV; have `GET /health` return HTTP `503` when stale (matching PR #2's `/health/cbsi` precedent) and hook it to an uptime monitor.
- [ ] **Retryable Slack emergency alerts:** track failed Slack webhook posts separately from `done:<recordingId>` so a Slack outage retries on the next tick without creating a duplicate Accelo ticket.
- [ ] *(Optional, recommended before cutover)* Set `ANTHROPIC_API_KEY` as a Worker secret to enable the Claude structured extractor already built in `worker/src/extract.ts`.

### 3. Remaining agent & routing tests (test DID 770-299-4626)
- [ ] Emergency, then decline the rate: it asks "anything else to note" before the goodbye.
- [ ] Unanswered emergency (accept the rate, don't answer 3000): the agent takes the call back. Slack `@channel` about 3–4 min after.
- [ ] Silence after the greeting.
- [ ] "Someone is hurt": goes to the emergency questions / 911 hang-up wording, never transfers to 911 (confirm `Allowed Extensions` enforces this).
- [ ] Asking for a person ("Can I talk to Matt?"): takes a message, shares no staff names.
- [ ] Ring group voicemail bypass: call 8010 (member 3000), let it ring past 20 s — confirm it goes to 8006, not 3000's voicemail.

### 4. On-call sync & readiness check (ship behind its own default-off / dry-run flag)
- [x] **Sheet auth settled:** use a private, read-only **Google service account** (Viewer on the schedule sheet), stored as a Worker secret.
- [x] **Shift hours confirmed:** Fri 5–10 PM, Sat/Sun/holidays 8 AM–10 PM (on-call tech); weeknights 5–10 PM → 8006.
- [x] **Accelo placeholder live:** "After-Hours – Unmatched Caller" (`17169`, affiliation `34612`).
- [x] Ring group **8010 "On-Call"** created 2026-12-14 (Id 291): Ring All, 30 s, no answer → queue 8006. Member: 3000 (Joe) for testing; nothing routes to it yet.
- [ ] Parse the `2026` tab (tech columns only: Joe Walsh 3002, Tim Nguyen 3003, Charles Loudermilk 3004, Patrick Page 3006, Tom Rowlinson 3001, Dylan Merry 3007) and fill the missing 2026 rows (Jun 8 – Aug 21). Keep the Sheet reader behind a small schedule interface so it can move to Hub later if desired.
- [ ] Point ext 5000 at 8010 (weekend/holiday shift) or 8006 (weeknights) in dry-run mode first, and Slack-warn when a shift has no row. Also confirm ext 5000 forwards every call straight to 8010/8006 so 5000's voicemail never answers.
- [ ] On-call readiness check and fix (see `docs/design.md`): during shifts only, every minute, verify the tech is 8010's sole member, logged in to the on-call queue (confirm per-queue XAPI endpoint first) and Available; warn in Slack if `IsRegistered` is false. Test XAPI writes on ext 3000 first (with approval).

---

## Only 3 decisions reserved for Lance (before cutover)

None of these block items 1–4 above:

1. **Overnight quiet hours (draft 10 PM–8 AM ET):** what happens to an overnight emergency (wake anyone, paging cadence beyond Slack `@channel`, and whether queue `8006` keeps its final forward to Matt Teli's cell `678-770-6393`)?
2. **Business-hours overflow replacement:** CBSI is also used when nobody answers during the day (calling Matt Teli's cell). Decide its replacement before cancelling CBSI so daytime coverage isn't dropped.
3. **Production cutover & CBSI cancellation:** approve the after-hours cutover below, keeping 8007 + CBSI as a one-click rollback for **30 days** (per `docs/design.md`) before cancelling CBSI (770-578-5011).

### Cutover checklist (once approved, after hours)
- [ ] 8002's after-hours route → AI agent 8100 (fallback stays 8007).
- [ ] AI agent "Assistant For" → ext 5000 (currently 3000 for testing).
- [ ] Rename ext 5000 "On-Call Technician" (first "On-Call", last "Technician"), so the 3CX transfer line names no staff.
- [ ] Ext 5000's routes: never voicemail.
- [ ] Watch the first night's calls, tickets and Slack posts; keep CBSI on standby for the 30-day rollback window, then cancel.
- [ ] Nice to have: turn on recording for the on-call queues.
