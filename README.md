# after-hours-oncall

Replaces Conquest Solutions' outside answering service with a 3CX AI agent, direct on-call routing and automatic Accelo tickets.

- **PBX:** `csatlanta.ga.3cx.us` (3CX V20 U10A, AI Edition), Telnyx trunk
- **Status:** design done; Worker ticket sweep written (dry run, [`worker/`](worker/README.md)). A separate Worker, `conquest-cbsi-relay`, relays CBSI answering-service tickets to #it-team (it replaced the Pipedream/TommyBot relay on 2026-12-14). Next: the no-code AI agent test on 770-299-4626, then on-call sync and paging

## How it works (short)
1. After hours, 770-953-2500 → 8002 → **3CX AI agent**. It collects name, company, callback number, email and the problem.
2. Non-emergency → details read back → **Accelo ticket** (Help Desk, Medium).
3. Emergency + clear yes to the after-hours rate → ext 5000 → **on-call tech's mobile** (weekends/holidays) → managers' queue 8006.
   → **Accelo ticket** (Emergency Service, Urgent). If nobody answers, the Worker keeps paging by SMS and voice until someone acknowledges.
4. A **Cloudflare Worker** reads the on-call schedule (Google Sheet), sets ext 5000's forwarding, keeps the on-call tech's status Available,
   matches callers in Accelo and creates the tickets.

## Docs
| File | What |
|---|---|
| [`docs/design.md`](docs/design.md) | Full Phase 1 design: call flow, Worker logic, 3CX settings, access, build order, open items |
| [`docs/3cx-current-config.md`](docs/3cx-current-config.md) | Today's 3CX setup, findings (global queue login, IP whitelist vs API), the 12/12 McBride incident |
| [`docs/ai-agent/instructions.md`](docs/ai-agent/instructions.md) | The AI agent's prompt |
| [`docs/ai-agent/setup.md`](docs/ai-agent/setup.md) | Step-by-step 3CX AI agent setup and test checklist |
| [`docs/prompt-transcripts.md`](docs/prompt-transcripts.md) | Transcripts of the current after-hours recordings |

## Planned layout
```
worker/          Cloudflare Worker (TypeScript, wrangler). Cron: on-call sync, ticket sweep, paging. Dry run by default.
sheet/           On-call Sheet template (OnCall, Holidays, Settings)
docs/            Design and runbooks
```

Secrets (3CX API client, Google service account, Accelo, Telnyx, LLM key) are **Worker secrets only**. Never commit them.
