"""Builds docs/after-hours-system-overview.pdf: a one-page overview of the whole after-hours system.

Run from the repo root:  python3 docs/build/system_overview_pdf.py
"""
import os
import sys

sys.path.insert(0, os.path.dirname(__file__))
from call_flow_pdf import (BONE, CELL, CELLB, F_AI, F_ALERT, F_PBX, F_PEOPLE, F_TICKET, GREY, H2, INK, NOTE, RED_DEEP,
                           RULE, SUB, Flow, header)
from reportlab.lib import colors
from reportlab.lib.pagesizes import landscape, letter
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import inch
from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

OUT = "docs/after-hours-system-overview.pdf"
F_WORKER = colors.HexColor("#FFE9D6")


class System(Flow):
    W, H = 10 * inch, 3.75 * inch

    def zone(self, x, y, w, h, title):
        self.lane(x, y, w, h, title)

    def draw(self):
        # Zone A: the phone system
        self.zone(0, 4, 316, 258, "3CX PHONE SYSTEM · csatlanta.ga.3cx.us · Telnyx trunk")
        R, RW = 170, 136
        self.box(10, 214, 140, 26, "<b>Callers</b> 770-953-2500")
        self.arrow([(80, 214), (80, 204)])
        self.box(10, 172, 140, 32, "<b>8002 main menu</b><br/>office hours + holidays")
        self.arrow([(150, 188), (R, 188)], "8–5", dx=-8, dy=7)
        self.box(R, 174, RW, 28, "<b>8003 IT Helpdesk</b> (unchanged)")
        self.arrow([(80, 172), (80, 160)], "after hours", dx=4, dy=0)
        self.box(10, 118, 140, 42, "<b>AI agent 8100</b><br/>“Conquest After-Hours”<br/>records, collects, decides",
                 fill=F_AI)
        self.arrow([(80, 118), (80, 106)], "emergency + rate yes", dx=4, dy=0)
        self.box(10, 76, 140, 30, "<b>Ext 5000</b><br/>“On-Call Technician”")
        self.arrow([(150, 91), (220, 91), (220, 126)], "shift days", at=0, dx=-30, dy=7)
        self.box(R, 126, RW, 32, "<b>Ring group 8010</b><br/>on-call help desk + field tech", fill=F_PEOPLE)
        self.arrow([(80, 76), (80, 62), (R, 62)], "weeknights", at=1, dx=-40, dy=7)
        self.arrow([(285, 126), (285, 78)], "no answer", dx=-50, dy=0)
        self.box(R, 46, RW, 32, "<b>Queue 8006</b> managers<br/>(85 s, then Matt Teli's cell)", fill=F_PEOPLE)
        self.label(10, 38, "Overnight 10 PM–8 AM: no transfer, morning callback.", width=200)
        self.label(10, 20, "AI can't answer: 3CX fallback + Slack @channel.", width=200)

        # Zone B: the Worker
        self.zone(372, 4, 196, 258, "CLOUDFLARE WORKER")
        self.box(382, 24, 176, 210,
                 "<para alignment='left'><font size='9'><b>after-hours-oncall</b></font><br/>TypeScript · runs every minute · KV for state<br/><br/>"
                 "<b>Ticket sweep:</b> reads each finished AI call (transcript, summary, recording, who answered) "
                 "and opens the ticket<br/><br/>"
                 "<b>Prompt swap:</b> day version 8 AM, overnight version 10 PM<br/><br/>"
                 "<b>On-call sync:</b> reads the Hub every 10 min; sets 8010 and 5000 (at cutover)<br/><br/>"
                 "<b>Shift notes</b> and <b>health checks</b> every 5 min</para>",
                 fill=F_WORKER)
        self.arrow([(372, 150), (316, 150)], "", color=INK)
        self.arrow([(316, 140), (372, 140)], "", color=INK)
        self.label(344, 105, "3CX API: call log, transcripts, recordings; sets prompt, 8010, 5000", width=56,
                   align="center")

        # Zone C: services
        self.zone(604, 4, 116, 258, "SERVICES")
        self.box(612, 186, 100, 48, "<b>Conquest Hub</b><br/>on-call schedule (who's on)", fill=F_PEOPLE)
        self.box(612, 116, 100, 48, "<b>Accelo</b><br/>tickets under contact + company", fill=F_TICKET)
        self.box(612, 46, 100, 48, "<b>Slack</b><br/>every call; @channel for urgent; health alerts",
                 fill=F_ALERT)
        self.arrow([(612, 210), (568, 210)], "schedule", dx=-20, dy=7)
        self.arrow([(568, 140), (612, 140)], "tickets", dx=-20, dy=7)
        self.arrow([(568, 70), (612, 70)], "alerts", dx=-18, dy=7)


def cols(blocks):
    cells = []
    for title, items in blocks:
        cells.append([Paragraph(title, H2)] + [Paragraph(t, CELL, bulletText="•") for t in items])
    t = Table([cells], colWidths=[3.33 * inch] * 3)
    t.setStyle(TableStyle([("VALIGN", (0, 0), (-1, -1), "TOP"), ("LEFTPADDING", (0, 0), (-1, -1), 4),
                           ("RIGHTPADDING", (0, 0), (-1, -1), 8), ("LINEAFTER", (0, 0), (1, 0), 0.5, RULE)]))
    return t


BUL = ParagraphStyle("B", parent=CELL, leftIndent=9, bulletIndent=0, spaceAfter=2)
CELL.leftIndent, CELL.bulletIndent, CELL.spaceAfter = 9, 0, 2

blocks = [
    ("What it does", [
        "Replaces the outside answering service ($195/mo) with a 3CX AI agent that answers every after-hours call.",
        "Collects name, company, callback number and email, asks if it's an emergency, and gets a clear yes to the "
        "after-hours rate before transferring.",
        "Emergencies reach the on-call techs from the Hub (Fri evening, weekends, holidays) or the managers queue "
        "(weeknights). Overnight: morning callback.",
        "Every call becomes an Accelo ticket on the right contact and company, with the transcript and recording.",
    ]),
    ("When", [
        "<b>Mon–Fri 8–5:</b> help desk, unchanged.",
        "<b>Mon–Thu 5–10 PM:</b> AI agent → managers queue 8006.",
        "<b>Fri 5–10 PM, Sat/Sun/holidays 8 AM–10 PM:</b> AI agent → ring group 8010 → 8006.",
        "<b>10 PM–8 AM:</b> AI agent, no transfer; Urgent ticket, Slack @channel, 8 AM reminder.",
        "Nobody answers (or it ends on Matt Teli's cell): Urgent ticket marked NO ONE ANSWERED + @channel.",
    ]),
    ("Safeguards and status", [
        "Health checks every 5 min; Slack alert after 3 failures in a row. Slack posts when the AI agent itself "
        "doesn't answer.",
        "Secrets live only in Cloudflare; nothing customer-related is stored in the repo.",
        "<b>Live now:</b> AI agent, tickets, Slack and health checks on test calls.",
        "<b>At cutover (needs approval):</b> 8002 after hours → AI agent; hand-off → 5000; on-call sync on; "
        "fallback → 8010; then cancel the answering service.",
    ]),
]


def build():
    doc = SimpleDocTemplate(OUT, pagesize=landscape(letter), leftMargin=0.5 * inch, rightMargin=0.5 * inch,
                            topMargin=0.4 * inch, bottomMargin=0.45 * inch, title="After-Hours System Overview",
                            author="Conquest Solutions")
    h = header()
    h._cellvalues[0][0] = Paragraph("After-Hours System Overview", h._cellvalues[0][0].style)
    story = [h,
             Paragraph("AI answering, on-call routing and ticketing for Conquest Solutions' main line. "
                       "Repo: github.com/conquest-solutions/after-hours-oncall", SUB),
             System(), Spacer(1, 2), cols(blocks)]

    def footer(canvas, doc):
        canvas.saveState()
        canvas.setFont("Helvetica", 7.5)
        canvas.setFillColor(GREY)
        canvas.drawString(0.5 * inch, 0.28 * inch, "Conquest Solutions • After-hours system overview • Internal")
        canvas.restoreState()

    doc.build(story, onFirstPage=footer, onLaterPages=footer)


if __name__ == "__main__":
    build()
