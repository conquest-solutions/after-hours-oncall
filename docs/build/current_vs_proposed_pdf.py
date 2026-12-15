"""Builds docs/after-hours-current-vs-proposed.pdf (current answering-service flow vs. the proposed one).

Run from the repo root:  python3 docs/build/current_vs_proposed_pdf.py
"""
from reportlab.lib import colors
from reportlab.lib.enums import TA_LEFT
from reportlab.lib.pagesizes import letter
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.lib.units import inch
from reportlab.platypus import (HRFlowable, Image, KeepTogether, Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle)

OUT = "docs/after-hours-current-vs-proposed.pdf"
# Colors from csatlanta.com (site CSS variables).
INK = colors.HexColor("#141414")      # --ink
BRAND = colors.HexColor("#CC0001")    # --red
RED_DEEP = colors.HexColor("#A30001") # --red-deep
GREY = colors.HexColor("#6E6A62")     # --grey
BONE = colors.HexColor("#F4F0E8")     # --bone
RULE = colors.HexColor("#E8E2D6")     # --bone-dim
NAVY = INK
RED = GREY        # old way: muted
GREEN = BRAND     # new way: brand red
LIGHT = BONE
LOGO = "docs/build/conquest-logo.png"

ss = getSampleStyleSheet()
H1 = ParagraphStyle("H1", parent=ss["Title"], fontName="Helvetica-Bold", fontSize=20, leading=24, textColor=NAVY,
                    alignment=TA_LEFT, spaceAfter=2)
SUB = ParagraphStyle("SUB", parent=ss["Normal"], fontSize=9.5, textColor=GREY, spaceAfter=10)
H2 = ParagraphStyle("H2", parent=ss["Heading2"], fontName="Helvetica-Bold", fontSize=13, leading=16, textColor=RED_DEEP,
                    spaceBefore=10, spaceAfter=4)
BODY = ParagraphStyle("BODY", parent=ss["Normal"], fontSize=9.5, leading=13)
SMALL = ParagraphStyle("SMALL", parent=BODY, fontSize=8.5, leading=11)
CELL = ParagraphStyle("CELL", parent=BODY, fontSize=8.8, leading=11.5)
CELLB = ParagraphStyle("CELLB", parent=CELL, fontName="Helvetica-Bold")
STEP = ParagraphStyle("STEP", parent=BODY, leftIndent=14, bulletIndent=2, spaceAfter=1.5)


def steps(items, color):
    return [Paragraph(t, STEP, bulletText=f"{i}.") for i, t in enumerate(items, 1)]


def bullets(items):
    return [Paragraph(t, STEP, bulletText="•") for t in items]


def box(title, color, flow):
    inner = [Paragraph(f'<font color="{color.hexval().replace("0x", "#")}"><b>{title}</b></font>', BODY), Spacer(1, 3)] + flow
    t = Table([[inner]], colWidths=[3.45 * inch])
    t.setStyle(TableStyle([
        ("BOX", (0, 0), (-1, -1), 0.8, color), ("BACKGROUND", (0, 0), (-1, -1), colors.white),
        ("LEFTPADDING", (0, 0), (-1, -1), 8), ("RIGHTPADDING", (0, 0), (-1, -1), 8),
        ("TOPPADDING", (0, 0), (-1, -1), 6), ("BOTTOMPADDING", (0, 0), (-1, -1), 8), ("VALIGN", (0, 0), (-1, -1), "TOP"),
    ]))
    return t


old_flow = steps([
    "Caller reaches the after-hours menu and presses 2 for an emergency (silence counts as an emergency too).",
    "A recorded rate notice plays, then the call is forwarded to the <b>outside answering service</b>.",
    "The service takes a message and calls our on-call line back.",
    "The on-call queue (8005) rings <b>every tech logged in to it</b> for 30 seconds, whether or not they're the "
    "one on call that night.",
    "No answer: the managers queue (8006), then Matt Teli's mobile, but only if the service stays on the line long enough.",
    "The service emails in a ticket, but the details are often wrong and it isn't attached to the client in Accelo. "
    "No recording of the on-call legs.",
], RED)

new_flow = steps([
    "Caller reaches our own <b>3CX AI receptionist</b> (recorded). It takes name, company, callback number and email, "
    "and reads them back.",
    "It asks if it's an emergency. If it isn't: one short question about the problem, then "
    "“anything else to note?”, and a ticket.",
    "Emergency: the caller must clearly accept the after-hours rate, then the AI <b>transfers the live call</b>.",
    "It rings <b>only the techs on call</b> (help desk + field, from the on-call schedule in the Conquest Hub) on their 3CX apps for 60 s.",
    "No answer: straight to the managers queue (8006). Never an extension voicemail.",
    "Within about a minute: an <b>Accelo ticket</b> under the matched client, plus a <b>Slack alert</b> for emergencies "
    "(<b>@channel</b> if nobody answered).",
], GREEN)

compare_rows = [
    ["", "Current (answering service)", "Proposed (AI + on-call routing)"],
    ["Who answers", "Outside service, which re-dials us", "Our own AI receptionist, on our phone system"],
    ["Who gets rung", "On-call queue 8005: every tech logged in to it", "Only the on-call help desk + field tech"],
    ["Emergency rate", "Recorded message; silence counted as yes", "Caller must say a clear yes before a transfer"],
    ["Caller on hold", "Hangs up, waits for a call back", "Stays on the line and is transferred live"],
    ["If nobody answers", "Depends on the service's retry timing", "Managers queue, then Slack @channel"],
    ["Ticket", "Emailed in by the service; details often wrong", "Automatic, about 1 minute after the call, from what the caller said"],
    ["Client match", "Never attached to the Accelo contact or company", "Matched to the Accelo contact and company: number, email, name, company"],
    ["Recording", "Off on the on-call queues", "AI part recorded and transcribed"],
    ["Visibility", "None until someone reports it", "Slack post for every after-hours call; @channel if an emergency goes unanswered"],
    ["Overnight", "Service doesn't call anyone after 10 PM", "No one woken; urgent ticket, Slack, morning callback"],
    ["On-call readiness", "Not checked", "During shifts the Worker keeps both on-call techs Available"],
    ["Ongoing cost", "<b>$195/month</b> ($2,340/year) answering-service fee", "No monthly fee: OpenAI usage per AI call minute; 3CX AI Edition and Cloudflare we already have"],
]


def compare_table():
    head = ParagraphStyle("HEAD", parent=CELLB, textColor=colors.white)
    data = [[Paragraph(c, head if r == 0 else CELLB if i == 0 else CELL) for i, c in enumerate(row)]
            for r, row in enumerate(compare_rows)]
    t = Table(data, colWidths=[1.25 * inch, 2.85 * inch, 2.9 * inch], repeatRows=1)
    t.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, 0), NAVY), ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
        ("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.white, LIGHT]),
        ("LINEBELOW", (0, 0), (-1, -1), 0.4, RULE), ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("LEFTPADDING", (0, 0), (-1, -1), 5), ("RIGHTPADDING", (0, 0), (-1, -1), 5),
        ("TOPPADDING", (0, 0), (-1, -1), 3), ("BOTTOMPADDING", (0, 0), (-1, -1), 3),
    ]))
    return t


incident = [
    ["Time (ET)", "What happened"],
    ["8:18", "Emergency call reaches the answering service"],
    ["8:23", "The service calls back: on-call queue 8005 rings the logged-in techs for 30 s. None were on call. No answer"],
    ["8:24", "Managers queue starts; the service hangs up after 54 s"],
    ["8:43 – 9:37", "Four retries, each hanging up after 15–23 s, before the 30 s hand-off to the managers"],
    ["9:44", "A tech calls the client back, <b>about 1 hour 26 minutes</b> after the call"],
]


def incident_table():
    data = [[Paragraph(c, CELLB if r == 0 else CELL) for c in row] for r, row in enumerate(incident)]
    t = Table(data, colWidths=[1.0 * inch, 6.0 * inch])
    t.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, 0), LIGHT), ("LINEBELOW", (0, 0), (-1, -1), 0.4, RULE),
        ("VALIGN", (0, 0), (-1, -1), "TOP"), ("LEFTPADDING", (0, 0), (-1, -1), 5),
        ("TOPPADDING", (0, 0), (-1, -1), 3), ("BOTTOMPADDING", (0, 0), (-1, -1), 3),
    ]))
    return t


def footer(canvas, doc):
    canvas.saveState()
    canvas.setFont("Helvetica", 7.5)
    canvas.setFillColor(GREY)
    canvas.drawString(0.75 * inch, 0.5 * inch, "Conquest Solutions • After-hours on-call: current vs. proposed • Internal draft")
    canvas.drawRightString(7.75 * inch, 0.5 * inch, f"Page {doc.page}")
    canvas.restoreState()


story = [
    Image(LOGO, width=2.4 * inch, height=2.4 * inch * 612 / 2904, hAlign="LEFT"),
    Spacer(1, 10),
    Paragraph("After-Hours Calls: Current Process vs. Proposed", H1),
    HRFlowable(width="100%", thickness=2, color=BRAND, spaceBefore=2, spaceAfter=4),
    Paragraph("Conquest Solutions • December 2026 • Proposal for approval • Being tested, not live for clients", SUB),
    Paragraph(
        "<b>Proposal:</b> replace the outside after-hours answering service with an AI receptionist on our own 3CX phone system. "
        "Calls go straight to the tech who is actually on call, and Accelo tickets and Slack alerts are created "
        "automatically. Clients would get a faster, more reliable emergency response, and we'd stop paying for a service "
        "that couldn't reach the right person. Nothing changes for clients until it's approved.", BODY),
    Paragraph("How a call flows", H2),
    Table([[box("CURRENT: outside answering service", RED, old_flow), box("PROPOSED: AI receptionist + on-call routing", GREEN, new_flow)]],
          colWidths=[3.55 * inch, 3.55 * inch],
          style=TableStyle([("VALIGN", (0, 0), (-1, -1), "TOP"), ("LEFTPADDING", (0, 0), (-1, -1), 0),
                            ("RIGHTPADDING", (0, 0), (-1, -1), 0)])),
    KeepTogether([
        Paragraph("Why change: the McBride Research call (Dec 12, 2026)", H2),
        Paragraph("A real emergency call shows the current flow's weak points:", BODY), Spacer(1, 3),
        incident_table(), Spacer(1, 4),
        Paragraph("Root causes: on-call queue 8005 rang the techs logged in to it, and none of them was the tech on call "
                  "(a snapshot later that morning showed about seven logged in), so nobody owned the call. "
                  "The service's retries hung up before 3CX could hand the call to the managers. And because recording "
                  "was off on the on-call queues, there was nothing to review.", SMALL),
    ]),
    KeepTogether([Paragraph("Side by side", H2), compare_table()]),
    KeepTogether([
        Paragraph("Expected benefits", H2),
        *bullets([
            "<b>Faster help for clients.</b> Emergency callers stay on the line and are transferred live to the on-call "
            "techs. No message-and-callback loop.",
            "<b>The right person, every time.</b> Routing follows the on-call schedule in the Conquest Hub, read every 10 minutes. During a shift "
            "the system keeps both on-call techs set to Available.",
            "<b>Nothing falls through.</b> If the tech doesn't answer, the managers queue picks up and Slack gets an "
            "<b>@channel</b>. Calls never end in someone's voicemail box.",
            "<b>Better tickets.</b> Every call becomes an Accelo ticket attached to the client, from what the caller said, "
            "with the callback number, email, problem and a link to the recording.",
            "<b>Clear billing.</b> The caller must clearly accept the after-hours rate before a transfer. A decline is noted "
            "on the ticket and in Slack.",
            "<b>A record of every call.</b> The AI part is recorded and transcribed, and each ticket links to the recording.",
            "<b>Would save $195/month ($2,340/year).</b> Cancel the answering service once the new flow is proven. It's built "
            "on the 3CX AI Edition and Cloudflare account we already have; the only new running cost is OpenAI usage per "
            "AI call minute.",
        ]),
    ]),
    KeepTogether([
        Paragraph("Where it stands and next steps if approved", H2),
        *bullets([
            "<b>Tested so far</b> (test number only): normal calls, emergencies and a live transfer; Accelo tickets and "
            "Slack alerts work. Schedule from the Conquest Hub, shift-start notes, overnight mode and health checks are built.",
            "<b>Decision needed:</b> approval to move after-hours calls from the answering service to this flow.",
            "<b>Before cutover:</b> turn on the on-call readiness check (it runs look-only today) and finish the "
            "remaining test calls.",
            "<b>Cutover, once approved</b> (after hours): point after-hours calls at the AI receptionist and watch the first night. "
            "Keep the answering service as a one-click fallback for 30 days, then cancel it.",
            "<b>Shift hours:</b> on-call tech Fri 5–10 PM and Sat/Sun/holidays 8 AM–10 PM. "
            "Weeknights 5–10 PM go to the managers queue. Overnight (10 PM–8 AM) nobody is rung; the caller "
            "gets a callback in the morning.",
        ]),
    ]),
]

doc = SimpleDocTemplate(OUT, pagesize=letter, leftMargin=0.75 * inch, rightMargin=0.75 * inch,
                        topMargin=0.65 * inch, bottomMargin=0.75 * inch,
                        title="After-Hours Calls: Current Process vs. Proposed", author="Conquest Solutions")
doc.build(story, onFirstPage=footer, onLaterPages=footer)
print("wrote", OUT)
