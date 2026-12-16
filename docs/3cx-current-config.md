# 3CX: current configuration and findings (2026-12-12)

Read-only, from the XAPI (`joemotest` client) and from call logs (Conquest Hub). Nothing was changed on the PBX.

## How after-hours calls flow today

```
770-953-2500 (Telnyx) → 8002 "8-6-2019 Conquest Solutions" (prompt: Main IVR 3-31-25.wav; 1/2/3 → 8003; timeout 30 s → 8003)
  └ out of office / holiday → 8007 "9-23-2020 After Hours" (prompt: speech_20261028125256441.wav, text-to-speech)
      1 → voicemail 5000 (emailed to support@csatlanta.com)
      2 → 8008 "Emergency Rate Announcement" (prompt: Emergency Rate Message 3-31-25.wav) → ext 5000 → answering service 770-578-5011
      no input for 60 s → 8008 (silence is treated as an emergency)
Answering service → calls 470-285-1001 → queue 8005 (at all hours) → no answer → 8006 → Matt Teli's mobile
(The 3CX path works at all hours, but the answering service is instructed not to call after 10 PM.)
```

## Queues and ring groups

| # | Name | Strategy | Timing | No answer → | Members |
|---|---|---|---|---|---|
| 8003 | IT Helpdesk | LongestWaiting | ring 25 s, max wait 180 s | ring group 8000 | 3003, 3001, 3002, 3004, 3006, 9000, 3000, 3007 |
| 8005 | On-Call (After Hours Technicians) | RingAll | ring 25 s, max wait 30 s | queue 8006 | 16 agents: 1001–1005, 1007, 1008, 1010, 1012, 3000–3004, 3006, 3007 |
| 8006 | On-Call (After Hours Management) | Hunt | ring 25 s, max wait 85 s | Matt Teli's mobile | 1200 Matt Teli, 2000 Ben Johnson, 2002 Matt Retter, 1000 Rose Retter |
| 1111 | IT Help Desk (ring group) | RingAll | 23 s | queue 8003 | 3002, 3003, 3004, 3006, 3001, 3007 |
| 8000 | Conquest Main Ring Group | RingAll | 20 s | queue 8003 | 1000, 1200, 2002, 2000, 1003, 1400, 1011, 1008 |

Recording is **disabled** on 8003, 8005 and 8006.

## Added for this project (not in any live call path yet)

| Ext | What | Set up |
|---|---|---|
| 8100 | AI agent "Conquest After-Hours" | Reachable only on the test number (via ext 3000) |
| 8101 | AI agent "Conquest Help Desk Overflow" (2026-12-16) | Assistant For 5001; AI unavailable → 5001; status check before transfer OFF (5001 has no phone); nothing routes to it |
| 5001 | "General Manager" (2026-12-16) | No device, no voicemail; every route → Matt Teli's cell 678-770-6393 |
| 8010 | Ring group "On-Call" | Not in any route yet |
| Outbound rule 50 | "Block AI agent 8100" | Blocks 8100 and 8101 from dialing out |

## Findings
- **8005 rings whoever is logged in to it, not who's on call.** About seven techs were logged in to 8005 during the McBride
  call, and none of them was on call. (Correction 2026-12-14: an earlier version said queue login is global. That's wrong.
  Techs log in and out of individual queues. The XAPI's per-user `QueueStatus` field is only a summary.)
  → The design calls the on-call tech's mobile directly through ext 5000 instead of using 8005.
- **The admin IP whitelist caps API tokens.** With Console Restrictions on, client-credentials tokens requested from non-whitelisted
  IPs come back as `receptionists` (403 on Users/Queues/etc.). With restrictions off, the same client gets `system_owners`.
  The same key worked on another PBX with no whitelist. 3CX's docs don't mention this behavior.
- The whitelist already includes all of Cloudflare's published IPv4 ranges (probably for the Hub), but no Cloudflare IPv6 ranges.
  Note: those ranges are shared by every Cloudflare customer and WARP user, so they give little protection on their own.
- The API rate-limits: tokens get rejected (401) after several quick requests. Space out calls and get a fresh token when needed.
- Holidays: Christmas and New Year's Day are recurring; the others are entered year by year.
- 770-299-4626 (rule "joemotest") → ext 3000 at all hours. This is the test number for the AI agent.

## Incident that started this: 2026-12-12, McBride Research (times ET)

| Time | Event |
|---|---|
| 8:18 | Caller → 8002 → 8007 → emergency → 8008 → ext 5000 → answering service |
| 8:20–8:22 | Answering service talks with the caller |
| 8:23:44 | Answering service → 470-285-1001 → **8005 rings for 30 s, no answer** → 8006 |
| 8:24:14 | **8006 rings Matt Teli, then Matt Retter**; the answering service hangs up at 54 s (Ben Johnson was out of office and skipped) |
| 8:43, 8:52, 9:19, 9:37 | Answering service retries 8005 but hangs up after 15–23 s each time, before the 30 s failover, so the managers were never tried again |
| 9:44 | Tim Nguyen calls the customer back (2 min) |

In 8005, about seven techs were logged in from the weekday helpdesk queue (snapshot taken 3½ hours later, so not certain for 8:23),
and none of them were on call. That's the problem the direct-to-mobile design fixes.
