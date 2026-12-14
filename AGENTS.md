# after-hours-oncall: brief for AI agents and contributors

Replacing the outside answering service on Conquest's office 3CX PBX (`csatlanta.ga.3cx.us`). Start with `docs/design.md`.

## Rules
1. **Ownership & autonomy.** Joe owns implementation, prompt tuning, testing, monitoring, schedule sync, and technical choices for this repo. Proceed autonomously on engineering work and non-live-PBX changes — only check in with Lance for live PBX changes (rule 3) and the 3 cutover/policy decisions listed in `docs/todo.md`.
2. **Read-only by default on the live PBX.** Reading 3CX (XAPI GETs, call logs), Accelo and the Sheet is fine.
3. **Any change to the live PBX needs explicit human approval in chat first**: forwarding, queues, receptionists, inbound rules,
   AI agents, user status, recording settings. Show exactly what will change, then ask.
4. **Never touch TrashTastic** (department GRP0000 "TrashTastic HQ", queue 9002, receptionist 9001, Smith AI, Twilio trunk).
5. Never change the 3CX SIP/RTP/web ports or the admin IP whitelist without asking.
6. **No secrets in the repo**: API keys, client secrets, tokens, service-account JSON. Use Worker secrets / `.dev.vars` (gitignored).
7. No call recordings, transcripts or customer data in the repo.
8. **Safe defaults.** Ticket sweep is live (`DRY_RUN=0`, test DID only). Any new PBX-write automation (on-call sync, readiness auto-fix, paging) must ship behind its own default-off / dry-run flag and log every change it would make until approved.
9. Business hours are Mon–Fri 8–5 ET. Test on the test DID (770-299-4626), never on 770-953-2500, unless the human says so.

## 3CX API notes
- Token: `POST /connect/token` (form fields `client_id`, `client_secret`, `grant_type=client_credentials`); about 60 min lifetime.
- **Admin IP whitelist caps tokens**: calls from non-whitelisted IPs get a `receptionists` role and 403. Cloudflare IPv4 ranges are
  whitelisted; the IPv6 ranges still need adding.
- Rate limit: tokens get 401 after several quick requests. Space out calls.
- **Queue login is per queue** (corrected 2026-12-14): techs log in and out of individual queues. The XAPI per-user `QueueStatus` field is only a summary — confirm which per-queue endpoint to use before automating queue login.
- OpenAPI spec: `GET /xapi/v1/swagger.yaml` (v20 U10, build 20.0.10.1821).

## Accelo ids
Issue types: Emergency Service (Remote Service) `18`, Remote Support – Help Desk `14`.
Priorities: Urgent `1`, High `2`, Medium `3`, Low `4`.
