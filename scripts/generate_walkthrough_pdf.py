from pathlib import Path
import html
import re

from reportlab.lib import colors
from reportlab.lib.enums import TA_CENTER
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import getSampleStyleSheet, ParagraphStyle
from reportlab.lib.units import mm
from reportlab.platypus import (
    SimpleDocTemplate,
    Paragraph,
    Spacer,
    PageBreak,
    Preformatted,
    Table,
    TableStyle,
)


ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "docs" / "PROJECT_WALKTHROUGH.md"
OUTPUT = ROOT / "docs" / "PROJECT_WALKTHROUGH.pdf"


def inline_markdown(text: str) -> str:
    text = html.escape(text)
    text = re.sub(r"`([^`]+)`", r"<font name='Courier' color='#14532d'>\1</font>", text)
    text = re.sub(r"\*\*([^*]+)\*\*", r"<b>\1</b>", text)
    text = re.sub(r"\[([^\]]+)\]\(([^)]+)\)", r'<link href="\2" color="#1d4ed8">\1</link>', text)
    return text


def add_page_number(canvas, doc):
    canvas.saveState()
    canvas.setStrokeColor(colors.HexColor("#d7e0e8"))
    canvas.line(18 * mm, 16 * mm, 192 * mm, 16 * mm)
    canvas.setFont("Helvetica", 8)
    canvas.setFillColor(colors.HexColor("#64748b"))
    canvas.drawString(18 * mm, 10 * mm, "Krikbuzz Live — AccioMatrix Project Walkthrough")
    canvas.drawRightString(192 * mm, 10 * mm, str(doc.page))
    canvas.restoreState()


def build():
    markdown = SOURCE.read_text(encoding="utf-8")

    doc = SimpleDocTemplate(
        str(OUTPUT),
        pagesize=A4,
        rightMargin=18 * mm,
        leftMargin=18 * mm,
        topMargin=18 * mm,
        bottomMargin=20 * mm,
        title="Krikbuzz Live — Complete Project Walkthrough",
        author="CHANDAN KUMAR MOHANTY",
    )

    styles = getSampleStyleSheet()
    styles.add(ParagraphStyle(
        name="CoverTitle",
        parent=styles["Title"],
        fontName="Helvetica-Bold",
        fontSize=28,
        leading=34,
        alignment=TA_CENTER,
        textColor=colors.HexColor("#0f172a"),
        spaceAfter=12,
    ))
    styles.add(ParagraphStyle(
        name="CoverSub",
        parent=styles["Normal"],
        fontName="Helvetica",
        fontSize=12,
        leading=18,
        alignment=TA_CENTER,
        textColor=colors.HexColor("#475569"),
    ))
    styles.add(ParagraphStyle(
        name="H1Custom",
        parent=styles["Heading1"],
        fontName="Helvetica-Bold",
        fontSize=18,
        leading=22,
        textColor=colors.HexColor("#0f172a"),
        spaceBefore=12,
        spaceAfter=8,
        keepWithNext=True,
    ))
    styles.add(ParagraphStyle(
        name="H2Custom",
        parent=styles["Heading2"],
        fontName="Helvetica-Bold",
        fontSize=13,
        leading=16,
        textColor=colors.HexColor("#0369a1"),
        spaceBefore=8,
        spaceAfter=5,
        keepWithNext=True,
    ))
    styles.add(ParagraphStyle(
        name="BodyCustom",
        parent=styles["BodyText"],
        fontName="Helvetica",
        fontSize=9.5,
        leading=14,
        textColor=colors.HexColor("#1e293b"),
        spaceAfter=5,
    ))
    styles.add(ParagraphStyle(
        name="BulletCustom",
        parent=styles["BodyText"],
        fontName="Helvetica",
        fontSize=9.5,
        leading=13,
        leftIndent=14,
        firstLineIndent=-7,
        textColor=colors.HexColor("#1e293b"),
        spaceAfter=3,
    ))
    styles.add(ParagraphStyle(
        name="QuoteCustom",
        parent=styles["BodyText"],
        fontName="Helvetica-Oblique",
        fontSize=10,
        leading=15,
        leftIndent=10,
        rightIndent=10,
        borderColor=colors.HexColor("#cbd5e1"),
        borderWidth=0.5,
        borderPadding=7,
        textColor=colors.HexColor("#334155"),
        spaceBefore=5,
        spaceAfter=8,
    ))

    story = []

    story.append(Spacer(1, 28 * mm))
    story.append(Paragraph("Krikbuzz Live", styles["CoverTitle"]))
    story.append(Paragraph(
        "Complete Code Walkthrough &<br/>AccioMatrix 20-Minute Presentation Guide",
        styles["CoverSub"],
    ))
    story.append(Spacer(1, 12 * mm))
    story.append(Table(
        [[
            Paragraph("<b>Frontend</b><br/>web-roan-sigma-18.vercel.app", styles["CoverSub"]),
            Paragraph("<b>Backend API</b><br/>krikbuzz-api-five.vercel.app", styles["CoverSub"]),
        ]],
        colWidths=[88 * mm, 88 * mm],
        style=TableStyle([
            ("BACKGROUND", (0, 0), (-1, -1), colors.HexColor("#f1f5f9")),
            ("BOX", (0, 0), (-1, -1), 0.7, colors.HexColor("#cbd5e1")),
            ("INNERGRID", (0, 0), (-1, -1), 0.5, colors.HexColor("#e2e8f0")),
            ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
            ("TOPPADDING", (0, 0), (-1, -1), 10),
            ("BOTTOMPADDING", (0, 0), (-1, -1), 10),
        ]),
    ))
    story.append(Spacer(1, 20 * mm))
    story.append(Paragraph("Prepared for a live code walkthrough", styles["CoverSub"]))
    story.append(PageBreak())

    in_code = False
    code_lines = []

    for raw_line in markdown.splitlines():
        line = raw_line.rstrip()

        if line.startswith("```"):
            if in_code:
                code = "\n".join(code_lines)
                story.append(Preformatted(
                    code,
                    style=ParagraphStyle(
                        name="Code",
                        fontName="Courier",
                        fontSize=7,
                        leading=9,
                        leftIndent=6,
                        rightIndent=6,
                        textColor=colors.HexColor("#0f172a"),
                        borderColor=colors.HexColor("#cbd5e1"),
                        borderWidth=0.5,
                        borderPadding=6,
                        backColor=colors.HexColor("#f8fafc"),
                    ),
                ))
                code_lines = []
            in_code = not in_code
            continue

        if in_code:
            code_lines.append(raw_line)
            continue

        if not line:
            story.append(Spacer(1, 2))
            continue

        if line.startswith("# "):
            story.append(Paragraph(inline_markdown(line[2:].strip()), styles["H1Custom"]))
        elif line.startswith("## "):
            story.append(Paragraph(inline_markdown(line[3:].strip()), styles["H2Custom"]))
        elif line.startswith("### "):
            story.append(Paragraph(inline_markdown(line[4:].strip()), styles["H2Custom"]))
        elif line.startswith("> "):
            story.append(Paragraph(inline_markdown(line[2:].strip()), styles["QuoteCustom"]))
        elif re.match(r"^[-*] ", line):
            story.append(Paragraph("• " + inline_markdown(line[2:].strip()), styles["BulletCustom"]))
        elif re.match(r"^\d+\.\s", line):
            story.append(Paragraph(inline_markdown(line), styles["BulletCustom"]))
        elif line.startswith("---"):
            story.append(Spacer(1, 4))
        else:
            story.append(Paragraph(inline_markdown(line), styles["BodyCustom"]))

    if in_code and code_lines:
        story.append(Preformatted("\n".join(code_lines), styles["Code"]))

    doc.build(story, onFirstPage=add_page_number, onLaterPages=add_page_number)
    return OUTPUT


if __name__ == "__main__":
    path = build()
    print(path)
