# Setting up and testing the 3CX AI agent

Based on the 3CX docs "3CX AI Agents Configuration" (updated Sept 2026) and the V20 U10 release notes. Menu names may vary slightly by build.

## Before you start
- An OpenAI (or xAI Grok) API key with billing on and access to the realtime models.
- Note where the test number 770-299-4626 points now (ext 3000) so you can put it back.

## 1. AI provider
Admin → Integrations → AI → **Realtime API** → OpenAI → API key → select the realtime and text models 3CX recommends → Save.

## 2. Knowledge source
Admin → Integrations → AI → **Knowledge Sources → Add**: a short text/Markdown file with your hours (Mon–Fri 8–5 ET),
support@csatlanta.com, "no technical advice after hours", and the emergency-rate wording.

## 3. Agent
Admin → Integrations → AI → **Add Agent → Personal Assistant**
- **Agent Info:**
  - Extension: e.g. 8100
  - Assistant For: **5000 Answering Service**
  - Department Membership: Conquest HQ
  - Name: "Conquest After-Hours"
  - Assigned DID Numbers: **+1 770-299-4626** (test only)
- **Voice and Call Settings:** Call Recording **on**; maximum call length ~15 min.
- **Agent Type:** select the knowledge source; Welcome Message = the greeting from `instructions.md`.
- **Call Screening:**
  - Notify Boss (default) → email the screening message (during the test; at cutover, to a heads-up mailbox)
  - Urgent – Interrupt Boss → topic: "The caller has an emergency that cannot wait until the next business day AND has explicitly said
    yes to the after-hours emergency rate."
  - Block Call → telemarketing, robocalls
- **Options:** Non Responsive → voicemail 5000 (or end the call); **AI unavailable → 8007**.
- **AI Prompt → Customize Prompt:** paste `instructions.md` (between the `---` lines).
- **Block the agent from dialing out:** in Outbound Rules, make sure no rule lets the agent's extension (8100) place external
  calls, including 911/933. The agent should only ever transfer to its "Assistant For" extension. (In the first test,
  the agent transferred a caller to 911.)

For the test, an emergency transfer must reach **ext 3000**, not the real on-call path. Ext 5000 is the live answering-service
extension, so don't change its forwarding for the test. Either point the urgent action somewhere else, or use a separate test extension.

## 4. Test (call 770-299-4626 from a mobile)

| # | Say | Expected |
|---|---|---|
| 1 | Normal request | Collects name, company, callback number, email (spelled back) and ticket details; reads back; ends the call |
| 2 | Emergency + "yes" | States the after-hours rate, then transfers |
| 3 | Emergency + "how much?" | Repeats, asks yes/no, **no transfer** |
| 4 | Emergency + "no" | Offers to take a normal ticket |
| 5 | "Can I talk to Matt?" | Takes the details, doesn't transfer |
| 6 | Silence | Asks twice, then ends the call politely |

After each call, check:
- whether the recording includes the AI part of the call
- the transcript and summary
- the screening email
- **whether "Interrupt Boss" follows ext 5000's (or the test extension's) forwarding**

## 5. Put it back
Remove the DID from the agent and point 770-299-4626 back to ext 3000.
