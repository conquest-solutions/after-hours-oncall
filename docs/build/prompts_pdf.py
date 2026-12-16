"""Builds docs/ai-agent-prompts.pdf: every AI agent prompt, exactly as the Worker loads it into 3CX.

Run from the repo root (after `node worker/scripts/build-prompts.mjs`):  python3 docs/build/prompts_pdf.py
"""
import json
import re
from xml.sax.saxutils import escape

from reportlab.lib import colors
from reportlab.lib.enums import TA_LEFT
from reportlab.lib.pagesizes import letter
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.lib.units import inch
from reportlab.platypus import (HRFlowable, Image, PageBreak, Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle)

OUT = "docs/ai-agent-prompts.pdf"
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
H2 = ParagraphStyle("H2", parent=ss["Heading2"], fontName="Helvetica-Bold", fontSize=14, leading=17, textColor=RED_DEEP,
                    spaceBefore=4, spaceAfter=4)
H3 = ParagraphStyle("H3", parent=ss["Heading3"], fontName="Helvetica-Bold", fontSize=10, leading=12.5, textColor=INK,
                    spaceBefore=6, spaceAfter=2)
BODY = ParagraphStyle("BODY", parent=ss["Normal"], fontSize=8.8, leading=11.6, spaceAfter=2)
LIST = ParagraphStyle("LIST", parent=BODY, leftIndent=12)
CELL = ParagraphStyle("CELL", parent=BODY, fontSize=8.6, leading=11, spaceAfter=0)
CELLB = ParagraphStyle("CELLB", parent=CELL, fontName="Helvetica-Bold")

gen = open("worker/src/prompts.generated.ts", encoding="utf-8").read()
over = open("worker/src/overnight.ts", encoding="utf-8").read()


def const(src, name):
    return json.loads(re.search(rf'export const {name} = (".*?");\n', src).group(1))


business_md = open("docs/ai-agent/instructions-business.md", encoding="utf-8").read()
business_body = business_md.split("\n---\n")[1].strip()
business_first = re.search(r'FirstMessage:\n(".*?")\n', business_md).group(1)
business_interrupt = re.search(r'Interrupt rule:\n"(.*?)"\n', business_md).group(1)

VERSIONS = [
    ("1. Day version (5 PM–10 PM weeknights, 8 AM–10 PM weekends and holidays)",
     "Live after hours. Transfers an emergency to the on-call team after a clear yes to the rate.",
     const(gen, "DAY_FIRST_MESSAGE"), const(over, "DAY_INTERRUPT"), const(gen, "DAY_PROMPT")),
    ("2. Overnight version, no rate (10 PM–8 AM, when the next morning is a weekday)",
     "Switched in by the Worker at 10 PM. Never transfers; emergencies get a callback in the morning.",
     const(gen, "OVERNIGHT_FIRST_MESSAGE"), const(gen, "OVERNIGHT_INTERRUPT"), const(gen, "OVERNIGHT_NORATE_PROMPT")),
    ("3. Overnight version, with rate (10 PM–8 AM before a Saturday, Sunday or holiday morning)",
     "Same as 2, plus the after-hours rate question for an emergency.",
     const(gen, "OVERNIGHT_FIRST_MESSAGE"), const(gen, "OVERNIGHT_INTERRUPT"), const(gen, "OVERNIGHT_RATE_PROMPT")),
    ("4. Business-hours overflow (ON HOLD, not in 3CX)",
     "Planned second agent (8101) behind 8003 IT Helpdesk's “On break” route. Emergencies go to the managers, no rate.",
     business_first, business_interrupt, business_body),
]


def inline(text):
    t = escape(text)
    t = re.sub(r"\*\*(.+?)\*\*", r"<b>\1</b>", t)
    t = re.sub(r"`(.+?)`", r"<font face='Courier'>\1</font>", t)
    return t


def render(prompt):
    out, para = [], []

    def flush():
        if para:
            first = para[0]
            style = LIST if re.match(r"^(\d+\.|-) ", first) else BODY
            out.append(Paragraph(inline(" ".join(p.strip() for p in para)), style))
            para.clear()

    for line in prompt.split("\n"):
        if line.startswith("## "):
            flush()
            out.append(Paragraph(inline(line[3:]), H3))
        elif not line.strip():
            flush()
        elif re.match(r"^(\d+\.|-) ", line):
            flush()
            para.append(line)
        else:
            para.append(line)
    flush()
    return out


def settings_table(first, interrupt):
    data = [[Paragraph("Greeting (FirstMessage)", CELLB), Paragraph(inline(first), CELL)],
            [Paragraph("Interrupt rule (when 3CX may transfer)", CELLB), Paragraph(inline(interrupt), CELL)]]
    t = Table(data, colWidths=[1.7 * inch, 5.3 * inch])
    t.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, -1), BONE), ("LINEBELOW", (0, 0), (-1, -1), 0.4, RULE),
        ("VALIGN", (0, 0), (-1, -1), "TOP"), ("LEFTPADDING", (0, 0), (-1, -1), 5),
        ("TOPPADDING", (0, 0), (-1, -1), 3), ("BOTTOMPADDING", (0, 0), (-1, -1), 3),
    ]))
    return t


def footer(canvas, doc):
    canvas.saveState()
    canvas.setFont("Helvetica", 7.5)
    canvas.setFillColor(GREY)
    canvas.drawString(0.75 * inch, 0.5 * inch, "Conquest Solutions • After-hours AI agent prompts • Internal")
    canvas.drawRightString(7.75 * inch, 0.5 * inch, f"Page {doc.page}")
    canvas.restoreState()


story = [
    Image(LOGO, width=2.4 * inch, height=2.4 * inch * 612 / 2904, hAlign="LEFT"),
    Spacer(1, 8),
    Paragraph("After-Hours AI Agent Prompts", H1),
    HRFlowable(width="100%", thickness=2, color=BRAND, spaceBefore=2, spaceAfter=4),
    Paragraph("Exact text the Worker loads into the 3CX AI agent (ext 8100). Source: "
              "https://github.com/conquest-solutions/after-hours-oncall/tree/main/docs/ai-agent", SUB),
]
for i, (title, note, first, interrupt, prompt) in enumerate(VERSIONS):
    if i:
        story.append(PageBreak())
    story += [Paragraph(escape(title), H2), Paragraph(escape(note), SUB), settings_table(first, interrupt),
              Spacer(1, 4), *render(prompt)]

doc = SimpleDocTemplate(OUT, pagesize=letter, leftMargin=0.75 * inch, rightMargin=0.75 * inch,
                        topMargin=0.65 * inch, bottomMargin=0.75 * inch,
                        title="After-Hours AI Agent Prompts", author="Conquest Solutions")
doc.build(story, onFirstPage=footer, onLaterPages=footer)
print("wrote", OUT)
