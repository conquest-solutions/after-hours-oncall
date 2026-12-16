"""Builds docs/after-hours-call-flow.pdf: the whole after-hours call flow, for presenting.

Page 1: the flowchart. Page 2: what happens when (by time of day), what gets recorded, and what is live today.
Run from the repo root:  python3 docs/build/call_flow_pdf.py
"""
from reportlab.lib import colors
from reportlab.lib.enums import TA_CENTER, TA_LEFT
from reportlab.lib.pagesizes import landscape, letter
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.lib.units import inch
from reportlab.platypus import Flowable, Image, PageBreak, Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

OUT = "docs/after-hours-call-flow.pdf"
LOGO = "docs/build/conquest-logo.png"
INK = colors.HexColor("#141414")
RED = colors.HexColor("#CC0001")
RED_DEEP = colors.HexColor("#A30001")
GREY = colors.HexColor("#6E6A62")
BONE = colors.HexColor("#F4F0E8")
RULE = colors.HexColor("#E8E2D6")
# Box fills by kind
F_PBX = colors.HexColor("#EDEDED")      # 3CX routing
F_AI = colors.HexColor("#E4ECF7")       # AI agent
F_PEOPLE = colors.HexColor("#E6F2E6")   # people ring
F_TICKET = colors.HexColor("#FFF4D6")   # Accelo ticket / Slack
F_ALERT = colors.HexColor("#FBE3E3")    # @channel alert
F_DEC = colors.white

ss = getSampleStyleSheet()
H1 = ParagraphStyle("H1", parent=ss["Title"], fontName="Helvetica-Bold", fontSize=18, leading=21, textColor=INK,
                    alignment=TA_LEFT, spaceAfter=0)
SUB = ParagraphStyle("SUB", parent=ss["Normal"], fontSize=9, textColor=GREY, spaceAfter=4)
H2 = ParagraphStyle("H2", parent=ss["Heading2"], fontName="Helvetica-Bold", fontSize=12.5, leading=15,
                    textColor=RED_DEEP, spaceBefore=8, spaceAfter=4)
BOX = ParagraphStyle("BOX", parent=ss["Normal"], fontSize=7.6, leading=9.2, alignment=TA_CENTER, textColor=INK)
LBL = ParagraphStyle("LBL", parent=BOX, fontSize=7, leading=8.2, fontName="Helvetica-Bold", textColor=RED_DEEP)
CELL = ParagraphStyle("CELL", parent=ss["Normal"], fontSize=8.6, leading=11, spaceAfter=0)
CELLB = ParagraphStyle("CELLB", parent=CELL, fontName="Helvetica-Bold")
HEAD = ParagraphStyle("HEAD", parent=CELLB, textColor=colors.white)
NOTE = ParagraphStyle("NOTE", parent=CELL, fontSize=8, textColor=GREY)


class Flow(Flowable):
    """The flowchart, drawn in a fixed 10 x 6.6 inch area. Coordinates are points from the bottom-left."""
    W, H = 10 * inch, 6.62 * inch

    def wrap(self, aw, ah):
        return self.W, self.H

    # ---- drawing helpers -------------------------------------------------------------------------------
    def box(self, x, y, w, h, text, fill=F_PBX, bold_first=True, stroke=GREY, dash=False):
        c = self.canv
        c.saveState()
        c.setFillColor(fill)
        c.setStrokeColor(stroke)
        c.setLineWidth(0.8)
        if dash:
            c.setDash(3, 2)
        c.roundRect(x, y, w, h, 4, fill=1, stroke=1)
        c.restoreState()
        p = Paragraph(text, BOX)
        pw, ph = p.wrap(w - 8, h)
        p.drawOn(c, x + 4, y + (h - ph) / 2)
        return (x, y, w, h)

    def diamond(self, cx, cy, w, h, text):
        c = self.canv
        c.saveState()
        c.setFillColor(F_DEC)
        c.setStrokeColor(RED)
        c.setLineWidth(1.1)
        path = c.beginPath()
        path.moveTo(cx, cy + h / 2)
        path.lineTo(cx + w / 2, cy)
        path.lineTo(cx, cy - h / 2)
        path.lineTo(cx - w / 2, cy)
        path.close()
        c.drawPath(path, fill=1, stroke=1)
        c.restoreState()
        p = Paragraph(f"<b>{text}</b>", BOX)
        pw, ph = p.wrap(w * 0.62, h)
        p.drawOn(c, cx - pw / 2, cy - ph / 2)

    def arrow(self, pts, label=None, at=0, dx=3, dy=2, color=INK):
        """Polyline through pts with an arrowhead at the end. Label next to segment `at`."""
        c = self.canv
        c.saveState()
        c.setStrokeColor(color)
        c.setFillColor(color)
        c.setLineWidth(0.9)
        for (x1, y1), (x2, y2) in zip(pts, pts[1:]):
            c.line(x1, y1, x2, y2)
        (x1, y1), (x2, y2) = pts[-2], pts[-1]
        import math
        a = math.atan2(y2 - y1, x2 - x1)
        s = 5
        path = c.beginPath()
        path.moveTo(x2, y2)
        path.lineTo(x2 - s * math.cos(a - 0.4), y2 - s * math.sin(a - 0.4))
        path.lineTo(x2 - s * math.cos(a + 0.4), y2 - s * math.sin(a + 0.4))
        path.close()
        c.drawPath(path, fill=1, stroke=0)
        c.restoreState()
        if label:
            (lx1, ly1), (lx2, ly2) = pts[at], pts[at + 1]
            self.label((lx1 + lx2) / 2 + dx, (ly1 + ly2) / 2 + dy, label)

    def label(self, x, y, text, width=110, align="left"):
        st = ParagraphStyle("l", parent=LBL, alignment=TA_LEFT if align == "left" else TA_CENTER)
        p = Paragraph(text, st)
        pw, ph = p.wrap(width, 40)
        p.drawOn(self.canv, x if align == "left" else x - pw / 2, y - ph / 2)

    def lane(self, x, y, w, h, title):
        c = self.canv
        c.saveState()
        c.setFillColor(colors.HexColor("#FAF8F4"))
        c.setStrokeColor(RULE)
        c.roundRect(x, y, w, h, 6, fill=1, stroke=1)
        c.setFillColor(RED_DEEP)
        c.setFont("Helvetica-Bold", 8)
        c.drawString(x + 6, y + h - 11, title)
        c.restoreState()

    # ---- the chart --------------------------------------------------------------------------------------
    def draw(self):
        W = self.W
        cx = W / 2

        # Top spine
        self.box(cx - 105, 448, 210, 24, "<b>Caller dials 770-953-2500</b>")
        self.arrow([(cx, 448), (cx, 434)])
        self.box(cx - 105, 404, 210, 30, "<b>8002 main menu</b><br/>3CX office hours + holiday list decide the route")
        # Business hours branch (right)
        self.arrow([(cx + 105, 419), (cx + 180, 419)], "Mon–Fri 8 AM–5 PM", dx=-34, dy=8)
        self.box(cx + 180, 404, 175, 30, "<b>Business hours: unchanged</b><br/>8003 IT Helpdesk, etc.", fill=F_PBX)
        self.arrow([(cx, 404), (cx, 384)], "After hours, weekends, holidays", dx=4, dy=0)
        self.box(cx - 105, 350, 210, 34,
                 "<b>AI agent 8100 “Conquest After-Hours”</b><br/>Call is recorded. Greeting first, then asks for:",
                 fill=F_AI)
        # AI fallback branch (left)
        self.arrow([(cx - 105, 367), (cx - 175, 367)], "AI can't answer", dx=-30, dy=8, color=RED)
        self.box(cx - 355, 345, 180, 44,
                 "<b>3CX fallback</b> (8007 today, ring group 8010 at cutover)<br/>"
                 "+ Slack <b>@channel</b>: “AI agent didn't answer”, caller and time", fill=F_ALERT)
        self.arrow([(cx, 350), (cx, 338)])
        self.box(cx - 105, 312, 210, 26,
                 "Name · company · callback number (read back) · email (spelled back)", fill=F_AI)
        self.arrow([(cx, 312), (cx, 300)])
        self.diamond(cx, 280, 150, 40, "“Is this an emergency?”")
        # Spam / silence note
        self.label(cx + 112, 325, "Silence or spam: asks again, then ends the call politely. "
                   "Silence never counts as an emergency.", width=190)

        # Lanes: not an emergency | evening/weekend emergency | overnight emergency
        lane_y, lane_h = 4, 248
        self.lane(4, lane_y, 166, lane_h, "NOT AN EMERGENCY")
        self.lane(178, lane_y, 362, lane_h, "EMERGENCY · 5–10 PM & WEEKENDS")
        self.lane(548, lane_y, W - 552, lane_h, "EMERGENCY · 10 PM–8 AM")

        # Branch arrows from the diamond
        self.arrow([(cx - 75, 280), (150, 280), (150, 236)], "No", at=0, dx=-70, dy=6)
        self.arrow([(cx, 260), (cx, 236)], "Yes", dx=4, dy=10)
        ox, ow = 556, W - 568
        self.arrow([(cx + 75, 280), (ox + ow / 2, 280), (ox + ow / 2, 236)], "Yes", at=0, dx=-10, dy=6)

        # ---- NOT AN EMERGENCY lane
        nx, nw = 12, 150
        self.box(nx, 190, nw, 46, "AI asks for a brief description of the problem (no troubleshooting)", fill=F_AI)
        self.arrow([(nx + nw / 2, 190), (nx + nw / 2, 176)])
        self.box(nx, 136, nw, 40, "“The help desk will follow up next business day.” Call ends.", fill=F_AI)
        self.arrow([(nx + nw / 2, 136), (nx + nw / 2, 122)])
        self.box(nx, 66, nw, 56, "<b>Accelo ticket</b>: Help Desk / Medium, under the caller's contact and company"
                 " + Slack post", fill=F_TICKET)
        self.label(nx, 36, "Asked for an emergency but declined the rate: same path, ticket notes "
                   "“declined emergency rate”. Never clearly answered: Help Desk / High.", width=nw)

        # ---- EVENINGS & WEEKEND DAYS lane
        lx = 188
        self.box(cx - 105, 196, 210, 36,
                 "Brief description, then: “Emergency services are billed at our after-hours rate. Do you accept?”",
                 fill=F_AI)
        self.arrow([(cx - 105, 214), (174, 214), (174, 156), (nx + nw, 156)], "No / unclear", at=0, dx=-40, dy=7)
        self.arrow([(cx, 196), (cx, 184)], "Clear yes", dx=4, dy=0)
        self.box(cx - 105, 160, 210, 24, "<b>Transfer to ext 5000</b> “On-Call Technician”", fill=F_PBX)
        # Split by day
        self.arrow([(cx - 40, 160), (cx - 40, 148), (lx + 65, 148), (lx + 65, 140)],
                   "Fri 5–10 PM, Sat, Sun, holidays", at=1, dx=-70, dy=7)
        self.arrow([(cx + 40, 160), (cx + 40, 148), (cx + 110, 148), (cx + 110, 98)], "Mon–Thu 5–10 PM", at=1,
                   dx=-22, dy=7)
        self.box(lx, 104, 130, 36, "<b>Ring group 8010 “On-Call”</b><br/>help desk + field tech from the Hub,"
                 " ring together 60 s", fill=F_PEOPLE)
        self.arrow([(lx + 130, 122), (cx + 20, 122), (cx + 20, 98)], "No answer", at=0, dx=-24, dy=7)
        self.box(330, 62, 200, 36, "<b>Queue 8006 managers</b><br/>Matt Teli → Ben Johnson → Matt Retter → "
                 "Rose Retter, 25 s each (85 s max)", fill=F_PEOPLE)
        self.arrow([(480, 62), (480, 52)])
        self.box(425, 16, 105, 36, "<b>Matt Teli's cell</b><br/>678-770-6393", fill=F_PEOPLE)
        # Outcomes
        self.arrow([(lx + 65, 104), (lx + 65, 94)], "Answered", dx=4, dy=0)
        self.box(lx, 50, 130, 44, "<b>Answered</b> → Accelo ticket Emergency / High, “answered by …”",
                 fill=F_TICKET)
        self.arrow([(360, 62), (360, 44)], "No one", dx=4, dy=2)
        self.box(lx, 8, 225, 36, "<b>Nobody answered</b> (or it ended on Matt's cell) → Emergency / Urgent "
                 "“NO ONE ANSWERED” + Slack <b>@channel</b>", fill=F_ALERT)
        self.arrow([(425, 30), (413, 30)])

        # ---- OVERNIGHT lane
        self.box(ox, 190, ow, 46, "Brief description. Fri, Sat and pre-holiday nights: also asks to accept the "
                 "after-hours rate.", fill=F_AI)
        self.arrow([(ox + ow / 2, 190), (ox + ow / 2, 176)])
        self.box(ox, 130, ow, 46, "“Our on-call team will call you back in the morning.” <b>No transfer</b>; "
                 "nobody is rung.", fill=F_AI)
        self.arrow([(ox + ow / 2, 130), (ox + ow / 2, 116)])
        self.box(ox, 76, ow, 40, "<b>Accelo ticket</b> Emergency / Urgent “OVERNIGHT” + Slack <b>@channel</b>",
                 fill=F_ALERT)
        self.arrow([(ox + ow / 2, 76), (ox + ow / 2, 62)])
        self.box(ox, 26, ow, 36, "8 AM: Slack reminder of overnight emergencies still open", fill=F_TICKET)


def footer(canvas, doc):
    canvas.saveState()
    canvas.setFont("Helvetica", 7.5)
    canvas.setFillColor(GREY)
    canvas.drawString(0.5 * inch, 0.32 * inch, "Conquest Solutions • After-hours call flow • Internal")
    canvas.drawRightString(10.5 * inch, 0.32 * inch, f"Page {doc.page}")
    canvas.restoreState()


def table(rows, widths):
    data = [[Paragraph(c, HEAD if r == 0 else CELLB if i == 0 else CELL) for i, c in enumerate(row)]
            for r, row in enumerate(rows)]
    t = Table(data, colWidths=[w * inch for w in widths], repeatRows=1)
    t.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, 0), INK),
        ("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.white, BONE]),
        ("LINEBELOW", (0, 0), (-1, -1), 0.4, RULE), ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("LEFTPADDING", (0, 0), (-1, -1), 5), ("RIGHTPADDING", (0, 0), (-1, -1), 5),
        ("TOPPADDING", (0, 0), (-1, -1), 3), ("BOTTOMPADDING", (0, 0), (-1, -1), 3),
    ]))
    return t


def header():
    logo = Image(LOGO, width=1.45 * inch, height=0.42 * inch)
    t = Table([[Paragraph("After-Hours Call Flow", H1), logo]], colWidths=[8.5 * inch, 1.5 * inch])
    t.setStyle(TableStyle([("VALIGN", (0, 0), (-1, -1), "MIDDLE"), ("LEFTPADDING", (0, 0), (-1, -1), 0),
                           ("RIGHTPADDING", (0, 0), (-1, -1), 0), ("ALIGN", (1, 0), (1, 0), "RIGHT")]))
    return t


when = [
    ["When (Eastern)", "Who answers", "An emergency (after the caller accepts the rate) goes to", "If nobody picks up"],
    ["Mon–Fri 8 AM–5 PM", "Help desk, as today", "Unchanged", "Unchanged"],
    ["Mon–Thu 5–10 PM", "AI agent (day version)", "Queue 8006 managers (no tech on call weeknights)",
     "Matt Teli's cell; ticket marked NO ONE ANSWERED + Slack @channel"],
    ["Fri 5–10 PM", "AI agent (day version)", "Ring group 8010: the weekend's help desk + field tech, 60 s, then 8006",
     "Same"],
    ["Sat, Sun, holidays 8 AM–10 PM", "AI agent (day version)", "Ring group 8010, then 8006", "Same"],
    ["Every night 10 PM–8 AM", "AI agent (overnight version)",
     "Nobody is rung. On-call calls back in the morning. Rate asked only when that morning is a weekend or holiday",
     "Urgent ticket + Slack @channel at once; 8 AM reminder"],
]

after = [
    ["After every call", "What happens (within a few minutes, automatically)"],
    ["Accelo ticket", "Opened under the matched contact and company (or a placeholder to fix up). Holds the caller's "
     "details, the problem, the emergency decision, who answered, the transcript summary and a link to the recording."],
    ["Slack", "A post for every after-hours call; <b>@channel</b> for an unanswered or overnight emergency, or when "
     "the AI agent itself didn't answer."],
    ["Who is on call", "Read from the Conquest Hub on-call schedule every 10 min. A Slack note at each shift start "
     "names the two techs. No one in the Hub for today's shift: calls go to 8006 and Slack warns that day."],
    ["Health checks", "Every 5 min (3CX, AI prompt, ring group, Accelo, Hub, today's shift, ticket sweep). Slack "
     "alert after 3 failures in a row."],
]

status = [
    ["Item", "Today", "At cutover (needs approval)"],
    ["After-hours route on 8002", "8007 → answering service (770-578-5011)", "AI agent 8100"],
    ["AI agent hand-off (“Assistant For”)", "Ext 3000 (testing)", "Ext 5000 “On-Call Technician”"],
    ["Ext 5000 forwarding", "Answering service", "Set by the Worker: 8010 on shift days, 8006 weeknights"],
    ["Ring group 8010 members", "Look-only: Slack shows what would change", "Kept in step with the Hub by the Worker"],
    ["AI agent fallback", "8007", "Ring group 8010"],
    ["Answering service", "In use", "Cancelled after the first night is checked"],
]


def build():
    doc = SimpleDocTemplate(OUT, pagesize=landscape(letter), leftMargin=0.5 * inch, rightMargin=0.5 * inch,
                            topMargin=0.4 * inch, bottomMargin=0.5 * inch, title="After-Hours Call Flow",
                            author="Conquest Solutions")
    story = [header(),
             Paragraph("Main number 770-953-2500 on 3CX (csatlanta.ga.3cx.us). Blue: the AI agent. Green: people "
                       "ringing. Yellow: ticket/Slack. Red: @channel alert.", SUB),
             Flow(),
             PageBreak(), header(), Spacer(1, 4),
             Paragraph("What happens when", H2), table(when, [1.9, 1.8, 3.6, 2.7]),
             Paragraph("After the call", H2), table(after, [1.9, 8.1]),
             Paragraph("What's live today", H2), table(status, [2.6, 3.4, 4.0]),
             Spacer(1, 4),
             Paragraph("The AI agent, Slack posts, tickets and health checks are running now on test calls. Real "
                       "after-hours callers still reach the answering service until the cutover steps are approved "
                       "and done after hours.", NOTE)]
    doc.build(story, onFirstPage=footer, onLaterPages=footer)


if __name__ == "__main__":
    build()
