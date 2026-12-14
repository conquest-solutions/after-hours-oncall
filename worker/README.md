# Worker: ticket sweep (Phase 1, step 1)

Cloudflare Worker. Every 2 minutes it turns each call the 3CX AI agent handled into one Accelo ticket.
**Dry run by default** (`DRY_RUN=1`): it logs the ticket it would create and creates nothing.

## What one run does

1. Gets a 3CX token (System Owner, so the Worker must call from a whitelisted IP range).
2. Reads `Recordings` where `ToDn` = the AI agent extension (`AI_AGENT_EXT`) from the last `LOOKBACK_HOURS`.
3. Skips calls already handled (KV `done:<recordingId>`, or `dry:<recordingId>` in dry run).
4. Waits for the call to end and for its transcript (up to `TRANSCRIPT_WAIT_MIN`, 2 min; after that it opens a
   High ticket that says "listen to the recording").
5. Reads `CallHistoryView` for the caller's number to see whether a person answered after the hand-off
   (anything answered other than the AI agent and `IGNORE_DNS`).
6. Sends the transcript to Claude (`claude-opus-5-5`, structured output) to pull out name, company,
   callback number, email, problem details, emergency choice and rate acceptance.
   Server-side refusal fallback (`fallbacks: "default"`) is on.
7. Classifies:

   | Outcome | Accelo type | Priority |
   |---|---|---|
   | Emergency, rate accepted, someone answered | 18 Emergency Service | High |
   | Emergency, rate accepted, nobody answered (or quiet hours) | 18 Emergency Service | Urgent (paging: step 3) |
   | Emergency, rate declined | 14 Help Desk | Medium |
   | Non-emergency | 14 Help Desk | Medium |
   | No transcript | 14 Help Desk | High |
   | Spam / wrong number | no ticket | |

8. Matches the caller in Accelo: caller ID → callback number → email → company + name →
   company only (exact name) → placeholder company "After-Hours – Unmatched Caller".
   Shared main lines are narrowed by email or name; if that fails, the ticket goes to the company with
   a needs-triage note.
9. Creates the ticket (live mode only) and remembers the recording id for 30 days.
10. **Emergencies → Slack:** posts to the on-call channel through an incoming webhook (`SLACK_WEBHOOK_URL`):
    caller, callback number, problem, call time and a link to the ticket. An unanswered emergency pings `@here`;
    an answered one doesn't. In dry run it only logs the message. A Slack failure is logged and never causes
    a second ticket. Timing: the alert goes out with the ticket, about 2–5 minutes after the call ends.


### Transcript reader: rule-based by default, Claude optional
Without `ANTHROPIC_API_KEY` the Worker reads each transcript with simple rules (`src/basic.ts`): it files each caller
answer under the question the agent just asked, and prefers what the caller confirmed when the agent read it back
(name, callback number, emailed spell-back). The ticket then includes the 3CX summary and a note to check the details
against the recording. To switch to Claude later, add the `ANTHROPIC_API_KEY` secret: no code change or redeploy.

## Setup

```bash
cd worker && npm install
```

```bash
npx wrangler kv namespace create STATE
```

Put the KV id and the real values for `PBX_CLIENT_ID`, `ACCELO_DEPLOYMENT`, `AI_AGENT_EXT` and the
placeholder company/affiliation ids in `wrangler.jsonc`. Then set the secrets:

```bash
npx wrangler secret put PBX_CLIENT_SECRET
```

```bash
npx wrangler secret put ACCELO_CLIENT_ID
```

```bash
npx wrangler secret put ACCELO_CLIENT_SECRET
```

```bash
npx wrangler secret put ANTHROPIC_API_KEY
```

```bash
npx wrangler secret put RUN_TOKEN
```

```bash
npx wrangler secret put SLACK_WEBHOOK_URL
```

The Slack webhook: api.slack.com/apps → Create New App → From scratch → Incoming Webhooks → On →
Add New Webhook to Workspace → pick the on-call channel. The URL is a secret: anyone with it can post
to that channel.

For local runs copy `.dev.vars.example` to `.dev.vars` (gitignored). Note: from a home or office IP
that is in the 3CX whitelist, `wrangler dev` works; from anywhere else the 3CX token is capped and
every call returns 403.

## Run and test

```bash
npm test
```

```bash
npm run typecheck
```

Manual run (honors `DRY_RUN`): `POST /run` with `Authorization: Bearer <RUN_TOKEN>`.
Logs: Cloudflare dashboard → Workers → after-hours-oncall → Logs (each result is one JSON line,
`job: "ticket-sweep"`).

## Going live

Only after dry-run logs look right for a few test calls on 770-299-4626, and with approval (AGENTS.md
rule 2 applies to anything that writes to Accelo too): set `DRY_RUN` to `"0"` and deploy. Calls already
seen in dry run are processed again in live mode, limited to the last `LOOKBACK_HOURS`; lower it to 1
for the first live deploy if you don't want tickets for the test calls.

## To verify on the first test call

- That the AI agent's call shows up in `Recordings` with `ToDn` = the agent extension, and that 3CX
  transcribes it (`Transcription` filled). If the agent's calls appear under a different field, change
  the `$filter` in `src/pbx.ts`.
- That `FromCallerNumber` (Recordings) and `SrcCallerNumber` (CallHistoryView) use the same format.
- That the hand-off to the tech's mobile shows as an answered segment (`humanAnswered`).
