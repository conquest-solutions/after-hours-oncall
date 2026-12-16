"""Builds docs/after-hours-technical-overview.pdf (the IT department's technical walk-through).

Run from the repo root:  python3 docs/build/technical_overview_pdf.py
"""
from reportlab.lib import colors
from reportlab.lib.enums import TA_LEFT
from reportlab.lib.pagesizes import letter
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.lib.units import inch
from reportlab.platypus import (HRFlowable, Image, KeepTogether, Paragraph, Preformatted, SimpleDocTemplate, Spacer,
                                Table, TableStyle)

OUT = "docs/after-hours-technical-overview.pdf"
INK = colors.HexColor("#141414")
RED_DEEP = colors.HexColor("#A30001")
BRAND = colors.HexColor("#CC0001")
GREY = colors.HexColor("#6E6A62")
BONE = colors.HexColor("#F4F0E8")
RULE = colors.HexColor("#E8E2D6")
LOGO = "docs/build/conquest-logo.png"

ss = getSampleStyleSheet()
H1 = ParagraphStyle("H1", parent=ss["Title"], fontName="Helvetica-Bold", fontSize=20, leading=24, textColor=INK,
                    alignment=TA_LEFT, spaceAfter=2)
SUB = ParagraphStyle("SUB", parent=ss["Normal"], fontSize=9.5, textColor=GREY, spaceAfter=8)
H2 = ParagraphStyle("H2", parent=ss["Heading2"], fontName="Helvetica-Bold", fontSize=13, leading=16, textColor=RED_DEEP,
                    spaceBefore=10, spaceAfter=4)
H3 = ParagraphStyle("H3", parent=ss["Heading3"], fontName="Helvetica-Bold", fontSize=10.5, leading=13, textColor=INK,
                    spaceBefore=6, spaceAfter=2)
BODY = ParagraphStyle("BODY", parent=ss["Normal"], fontSize=9.3, leading=12.5, spaceAfter=3)
CELL = ParagraphStyle("CELL", parent=BODY, fontSize=8.5, leading=10.8, spaceAfter=0)
CELLB = ParagraphStyle("CELLB", parent=CELL, fontName="Helvetica-Bold")
HEAD = ParagraphStyle("HEAD", parent=CELLB, textColor=colors.white)
BUL = ParagraphStyle("BUL", parent=BODY, leftIndent=12, bulletIndent=2, spaceAfter=1.5)
MONO = ParagraphStyle("MONO", parent=ss["Code"], fontName="Courier", fontSize=7.6, leading=9.4, textColor=INK,
                      backColor=BONE, borderPadding=6, leftIndent=4, rightIndent=4, spaceBefore=2, spaceAfter=6)


def bullets(items):
    return [Paragraph(t, BUL, bulletText="•") for t in items]


def table(rows, widths):
    data = [[Paragraph(c, HEAD if r == 0 else CELLB if i == 0 else CELL) for i, c in enumerate(row)]
            for r, row in enumerate(rows)]
    t = Table(data, colWidths=[w * inch for w in widths], repeatRows=1)
    t.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, 0), INK),
        ("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.white, BONE]),
        ("LINEBELOW", (0, 0), (-1, -1), 0.4, RULE), ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("LEFTPADDING", (0, 0), (-1, -1), 4), ("RIGHTPADDING", (0, 0), (-1, -1), 4),
        ("TOPPADDING", (0, 0), (-1, -1), 2.5), ("BOTTOMPADDING", (0, 0), (-1, -1), 2.5),
    ]))
    return t


def footer(canvas, doc):
    canvas.saveState()
    canvas.setFont("Helvetica", 7.5)
    canvas.setFillColor(GREY)
    canvas.drawString(0.75 * inch, 0.5 * inch, "Conquest Solutions • After-hours AI answering: technical overview • Internal")
    canvas.drawRightString(7.75 * inch, 0.5 * inch, f"Page {doc.page}")
    canvas.restoreState()


components = [
    ["Component", "Where", "Role"],
    ["3CX V20 U10 (AI Edition)", "csatlanta.ga.3cx.us, Telnyx trunk", "Main number 770-953-2500 → main menu 8002. After hours today: 8002 → after-hours menu 8007 → answering service."],
    ["AI agent 8100 “Conquest After-Hours”", "3CX (OpenAI realtime voice, “marin”)", "Personal Assistant agent. Collects details, asks about the emergency and rate, hands emergencies to its “Assistant For” extension. Fallback if the AI can't start: 8007 (today's menu). Max call 15 min; spam and no-response end the call."],
    ["Ext 5000", "3CX", "Hand-off point for emergency transfers (today: the answering-service forward). At cutover: renamed “On-Call Technician”, routes never end in voicemail."],
    ["Ring group 8010 “On-Call”", "3CX (Id 291)", "Ring All, 60 s, the on-call help desk tech + field tech on their 3CX apps. No answer → 8006."],
    ["Queue 8006 managers", "3CX (unchanged)", "Hunt 1200 → 2000 → 2002 → 1000, 25 s each, 85 s max, then Matt Teli's cell (678-770-6393)."],
    ["Cloudflare Worker “after-hours-oncall”", "Cloudflare Workers + KV", "TypeScript. Cron every minute. Ticket sweep, overnight prompt swap, schedule sync, shift notes, health checks. KV holds state only (dedupe keys, schedule copy, health)."],
    ["Conquest Hub on-call schedule", "api.hub.csatlanta.com", "Source of truth for who is on call. Read with an API key every 10 min."],
    ["Accelo", "conquestsolutions.accelo.com", "Tickets (issues) under the matched contact/company. Service application credentials."],
    ["Slack", "Incoming webhook", "Post for every after-hours call; @channel for an unanswered or overnight emergency; health alerts."],
]

flow = """Caller -> 770-953-2500 -> 8002 main menu
  business hours  -> unchanged (8003 IT Helpdesk ...)
  after hours / weekend / holiday  -> AI agent 8100  (recorded; greeting says so)
     1. name, company, callback number (read back), email (spelled back)
     2. "Is this an emergency?"  (silence: asks twice, then ends; silence is never an emergency)
     |- no  -> one problem question, "anything else to note?", close -> Accelo ticket (Help Desk / Medium)
     '- yes -> problem -> after-hours rate: must be a clear yes
              |- declined / unclear -> ticket, no transfer (Slack heads-up)
              '- accepted -> transfer to "Assistant For" ext 5000
                    weekend/holiday shift -> ring group 8010 (help desk + field tech, 60 s) -> 8006
                    weeknight 5-10 PM     -> 8006 managers
                    8006 no answer        -> Matt Teli's cell
  overnight 10 PM-8 AM -> overnight version of the agent: never transfers; callback "in the morning"
                          -> Urgent ticket + Slack @channel + 8 AM reminder"""

hours = [
    ["Window (Eastern)", "Who is rung for an emergency", "Agent version"],
    ["Mon–Fri 8 AM–5 PM", "Unchanged business-hours routing (AI not involved)", "n/a"],
    ["Weeknights 5–10 PM", "Managers queue 8006", "Day: asks the rate, transfers"],
    ["Fri 5–10 PM; Sat/Sun/holidays 8 AM–10 PM", "On-call help desk + field tech (8010), then 8006", "Day: asks the rate, transfers"],
    ["10 PM–8 AM, every night", "Nobody: callback in the morning", "Overnight: no transfer. Asks the rate only when the next morning is a Sat, Sun or holiday"],
]

outcomes = [
    ["Outcome", "When", "Accelo type / priority", "Slack"],
    ["Non-emergency", "Caller said not an emergency", "Help Desk (14) / Medium", "Post"],
    ["Rate declined", "Emergency, rate declined", "Help Desk (14) / Medium", "Post (info)"],
    ["Rate unconfirmed", "Emergency, no clear yes/no to the rate", "Help Desk (14) / High", "Post (warning)"],
    ["Emergency answered", "Accepted; a person picked up on a 3CX extension", "Emergency (18) / High", "Post"],
    ["Emergency unanswered", "Accepted; nobody picked up on 3CX (an outside leg such as Matt Teli's cell never counts)", "Emergency (18) / Urgent", "<b>@channel</b>, plus “Sent to …” when it went to an outside number"],
    ["Overnight emergency", "Emergency 10 PM–8 AM (and a yes to the rate on nights that ask)", "Emergency (18) / Urgent", "<b>@channel</b>; listed again at 8 AM until resolved"],
    ["No transcript", "Recording has no transcript", "Help Desk (14) / High", "Post: listen to the recording"],
    ["Spam / no speech", "Caller never spoke", "No ticket", "None"],
]

jobs = [
    ["Schedule", "Job", "What it does"],
    ["Every minute", "Ticket sweep", "3CX Recordings where ToDn = 8100 (last 6 h) → wait for the transcript (2 min) → call log for that caller (45-min window) → extract, classify, match, ticket, Slack. KV <font face='Courier'>done:&lt;recordingId&gt;</font> makes it one ticket per call."],
    ["Every minute", "Overnight prompt swap", "At 10 PM / 8 AM ET writes the agent's SystemPrompt, FirstMessage and Interrupt rule (overnight-rate, overnight-no-rate or day), then reads them back. Refuses to overwrite a prompt it doesn't recognize. Kill switch: <font face='Courier'>PROMPT_SWAP=off</font>."],
    ["Every minute", "Shift-start note", "Once per stretch (e.g. Fri 5 PM – Sun 10 PM): Slack note with who's on call and what 8010 rings now."],
    ["Every minute (8–10 AM)", "Morning reminder", "Once a day: overnight emergencies whose tickets are still open, with @channel."],
    ["Every 10 min", "Hub sync", "GET /api/v1/field-service/schedule/on-call?from=&to= (≤400 days). Saves the schedule; a failed read keeps the last good copy."],
    ["Every 5 min", "Health checks", "Results to Slack (see Monitoring)."],
]

match_rows = [
    ["Order", "Matched on", "Result"],
    ["1", "Callback number the caller said → contact phone/mobile", "Contact + company"],
    ["2", "Email the caller spelled → contact email", "Contact + company"],
    ["3", "Company name (fuzzy), then the caller's name within it", "Contact, or company only"],
    ["4", "Nothing matched", "Placeholder company “After-Hours – Unmatched Caller”, flagged needs-triage"],
]

checks = [
    ["Check", "Fails when"],
    ["config", "A required Worker setting or secret is missing"],
    ["3cx", "The 3CX API client can't get a token or read"],
    ["ai-prompt", "The live agent prompt isn't the version the clock calls for (3-min grace), or is an unknown prompt"],
    ["ring-group", "Ring group 8010 is missing or unreadable"],
    ["accelo", "Accelo API credentials don't work"],
    ["hub", "No Hub read in 2 hours (shows the last Hub reply)"],
    ["schedule-today", "Fri–Sun or a holiday and nobody (no help desk tech) is on call in the Hub. Day-of only by design"],
    ["sweep / tickets", "The sweep hasn't run, errors, or a call failed to become a ticket"],
]

secrets = [
    ["Secret (Worker only)", "Used for"],
    ["PBX_CLIENT_SECRET", "3CX XAPI client “anservice” (System Owner): recordings, call log, agent prompt, ring group, statuses"],
    ["ACCELO_CLIENT_ID / _SECRET", "Accelo service application: search contacts/companies, create issues"],
    ["HUB_API_KEY", "Conquest Hub on-call schedule (read)"],
    ["SLACK_WEBHOOK_URL", "Posts to the on-call Slack channel"],
    ["RUN_TOKEN", "Bearer token for the Worker's admin endpoints (/checks, /schedule, /schedule/sync, /recent, /shift-notice/test)"],
]

story = [
    Image(LOGO, width=2.4 * inch, height=2.4 * inch * 612 / 2904, hAlign="LEFT"),
    Spacer(1, 8),
    Paragraph("After-Hours AI Answering: Technical Overview", H1),
    HRFlowable(width="100%", thickness=2, color=BRAND, spaceBefore=2, spaceAfter=4),
    Paragraph("Conquest Solutions IT • December 2026 • Built and running against the test number; not live for clients", SUB),
    Paragraph(
        "Replaces the outside after-hours answering service (770-578-5011, $195/mo) with a 3CX AI agent plus a Cloudflare "
        "Worker. The agent answers and, for an accepted emergency, transfers the live call to the on-call techs. The Worker "
        "turns every agent call into an Accelo ticket and a Slack post, follows the on-call schedule in the Conquest Hub, "
        "switches the agent to an overnight version at 10 PM, and watches the whole chain.", BODY),
    Paragraph("<b>Today:</b> the agent (ext 8100) answers only the test number 770-299-4626. The Worker is live and creates "
              "real tickets from those calls. Real after-hours calls still go to the answering service until cutover.", BODY),
    Paragraph("Code and docs: https://github.com/conquest-solutions/after-hours-oncall", SUB),

    Paragraph("1. Components", H2),
    table(components, [1.65, 1.6, 3.75]),

    KeepTogether([Paragraph("2. Call flow", H2), Preformatted(flow, MONO)]),

    KeepTogether([
        Paragraph("3. Hours and agent versions", H2),
        table(hours, [1.9, 2.4, 2.7]),
        Paragraph("Shift times come from the Hub's shift dates: each date 8 AM–10 PM, plus the Friday 5–10 PM before a "
                  "weekend that starts Saturday. A holiday's own date wins over a derived Friday. Consecutive days with the "
                  "same two techs form one stretch: they stay in 8010 from the first start to the last end, since nobody is "
                  "rung overnight anyway.", BODY),
    ]),

    Paragraph("4. Worker jobs", H2),
    table(jobs, [1.15, 1.25, 4.6]),

    Paragraph("5. Ticket pipeline", H2),
    Paragraph("<b>Answered or not.</b> From the call-log rows for the caller in the 45 minutes after the agent picked up, "
              "a person answered only if a row was answered on one of our 3CX extensions or queue agents. These never "
              "count: the agent, the menus (8002/8007/8008), voicemail boxes, 911/933, and any outside number, because 3CX "
              "can't tell a person from a mobile's voicemail. An emergency that ends on Matt Teli's cell is therefore "
              "“unanswered”, and the ticket and Slack post say it was sent there.", BODY),
    Paragraph("<b>Extraction.</b> The agent reads the details back on the call, so a rule-based reader pulls name, company, "
              "callback number, email, emergency and rate answers from the 3CX transcript. If an Anthropic API key is "
              "added, the Worker uses Claude for extraction instead (optional, not set today).", BODY),
    KeepTogether([Paragraph("Outcomes", H3), table(outcomes, [1.25, 2.3, 1.45, 2.0])]),
    KeepTogether([Paragraph("Matching the caller in Accelo (first hit wins; caller ID is reference only)", H3),
                  table(match_rows, [0.5, 3.9, 2.6])]),

    KeepTogether([
        Paragraph("6. On-call schedule (Conquest Hub)", H2),
        *bullets([
            "Each Hub shift has a label, start/end dates and two people. Names map to extensions by first name: help desk "
            "Tom/Thomas 3001, Joe W 3002, Tim 3003, Charles 3004, Patrick 3006, Dylan 3007; field Armando 1002, "
            "Jeremiah 1004, Lou 1005, Peter 1007, Julian 1010, Brandon 1012. A new tech needs one line in "
            "<font face='Courier'>worker/src/schedule.ts</font>.",
            "The Google Sheet and its Apps Script are retired (Dec 15). The Worker accepts and ignores the old script's posts.",
            "<b>On-call sync is look-only today.</b> The shift-start note lists what it would change (8010 members, set "
            "both techs Available, restore their status at stretch end). Turning it live needs approval.",
        ]),
    ]),

    KeepTogether([
        Paragraph("7. Overnight mode", H2),
        *bullets([
            "3CX has no time-of-day setting for an agent's prompt, so the Worker swaps it: day version at 8 AM, overnight "
            "version at 10 PM (with or without the rate question, by whether the next morning is a weekend or holiday).",
            "The prompts live in <font face='Courier'>docs/ai-agent/</font> and are compiled into the Worker; a test fails "
            "if they drift. Each write is read back; a failure alerts Slack (at most every 2 h) and the ai-prompt check goes red.",
            "If the Worker were down at 10 PM, the agent would stay on the day version: emergencies would still transfer "
            "(to 8010/8006). That's the safe failure.",
        ]),
    ]),

    KeepTogether([
        Paragraph("8. Monitoring", H2),
        table(checks, [1.3, 5.7]),
        Paragraph("A check that fails 3 runs in a row (10–15 min) posts to Slack with a fix; one-off blips stay quiet. It reminds every 2 h, and post a recovery note. If Slack itself fails, the "
                  "Worker opens an Accelo ticket instead.", BODY),
    ]),

    KeepTogether([
        Paragraph("9. Security and guardrails", H2),
        table(secrets, [1.7, 5.3]),
        Spacer(1, 4),
        *bullets([
            "Secrets live only in Cloudflare (Worker secrets). Nothing secret, and no recordings, transcripts or customer "
            "data, is in the Git repo. Recordings and transcripts stay in 3CX; the ticket links to them.",
            "The agent can transfer only to its “Assistant For” extension (Allowed Extensions locked). It never dials 911 "
            "or any number a caller gives; a caller in danger is told to hang up and call 911.",
            "All Worker writes to 3CX are limited to the agent's prompt fields; ring group and status changes are look-only "
            "until approved. Every 3CX routing change is made by a person, with approval.",
            "Out of scope and untouched: TrashTastic (department, queue 9002, Smith AI, Twilio trunk).",
        ]),
    ]),

    KeepTogether([
        Paragraph("10. Testing, cutover and rollback", H2),
        Paragraph("<b>Tested on 770-299-4626:</b> normal calls, emergencies, a live transfer, tickets matched in Accelo, "
                  "Slack posts. <b>Still to test:</b> declined rate, unanswered emergency, silence, “someone is hurt”, "
                  "asking for a person, the overnight version after 10 PM, and the first real shift note (Fri Dec 18, 5 PM).", BODY),
        Paragraph("<b>Cutover (after hours, with approval):</b> 8002's after-hours route → 8100 (fallback stays 8007); "
                  "agent “Assistant For” → ext 5000; rename 5000 “On-Call Technician”; 5000's routes never to voicemail; "
                  "turn on the on-call sync. Watch the first night's calls, tickets and Slack posts.", BODY),
        Paragraph("<b>Rollback:</b> point 8002's after-hours route back to 8007 (one setting). The answering-service forward "
                  "stays in place for 30 days, then the service is cancelled.", BODY),
    ]),

    KeepTogether([
        Paragraph("11. Open items", H2),
        *bullets([
            "2027 shifts aren't in the Hub yet (warned about only on the day).",
            "Approve turning the on-call sync live (8010 members, Available, restore at stretch end).",
            "Business-hours overflow: a second agent behind 8003's “On break” route is built in the Worker, on hold.",
            "Rotate the 3CX API secret, Slack webhook and Hub API key (all were handled in chat during the build).",
            "Recording is off on the on-call queues (8003/8005/8006); turning it on is recommended.",
        ]),
    ]),
]

doc = SimpleDocTemplate(OUT, pagesize=letter, leftMargin=0.75 * inch, rightMargin=0.75 * inch,
                        topMargin=0.65 * inch, bottomMargin=0.75 * inch,
                        title="After-Hours AI Answering: Technical Overview", author="Conquest Solutions")
doc.build(story, onFirstPage=footer, onLaterPages=footer)
print("wrote", OUT)
