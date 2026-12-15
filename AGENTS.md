# after-hours-oncall: brief for AI agents and contributors

Replacing the outside answering service on Conquest's office 3CX PBX (`csatlanta.ga.3cx.us`). Start with `docs/design.md`.

## Rules
1. **Read-only by default.** Reading 3CX (XAPI GETs, call logs), Accelo and the Hub on-call schedule is fine.
2. **Any change to the live PBX needs explicit human approval in chat first**: forwarding, queues, receptionists, inbound rules,
   AI agents, user status, recording settings. Show exactly what will change, then ask.
3. **Never touch TrashTastic** (department GRP0000 "TrashTastic HQ", queue 9002, receptionist 9001, Smith AI, Twilio trunk).
4. Never change the 3CX SIP/RTP/web ports or the admin IP whitelist without asking.
5. **No secrets in the repo**: API keys, client secrets, tokens, service-account JSON. Use Worker secrets / `.dev.vars` (gitignored).
6. No call recordings, transcripts or customer data in the repo.
7. Worker jobs are **dry run by default** (`DRY_RUN=1`) and log every change they would make.
8. Business hours are Mon–Fri 8–5 ET. Test on the test DID (770-299-4626), never on 770-953-2500, unless the human says so.

## 3CX API notes
- Token: `POST /connect/token` (form fields `client_id`, `client_secret`, `grant_type=client_credentials`); about 60 min lifetime.
- **Admin IP whitelist caps tokens**: calls from non-whitelisted IPs get a `receptionists` role and 403. Cloudflare IPv4 ranges are
  whitelisted; the IPv6 ranges still need adding.
- Rate limit: tokens get 401 after several quick requests. Space out calls.
- Queue login (`QueueStatus`) is global per user, not per queue. Don't rely on it for on-call.
- OpenAPI spec: `GET /xapi/v1/swagger.yaml` (v20 U10, build 20.0.10.1821).

## Accelo ids
Issue types: Emergency Service (Remote Service) `18`, Remote Support – Help Desk `14`.
Priorities: Urgent `1`, High `2`, Medium `3`, Low `4`.
