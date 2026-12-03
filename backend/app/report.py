from io import BytesIO
from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import getSampleStyleSheet
from reportlab.lib.units import mm
from reportlab.platypus import SimpleDocTemplate, Paragraph, Spacer, Table, TableStyle

GOLD = colors.HexColor("#b7860c"); INK = colors.HexColor("#121a2b")

def build_pdf(sample, result) -> bytes:
    d = result.data
    buf = BytesIO()
    doc = SimpleDocTemplate(buf, pagesize=A4, leftMargin=18*mm, rightMargin=18*mm, topMargin=16*mm)
    st = getSampleStyleSheet()
    story = [Paragraph("<b>AurumNDT — Eddy Current Test Certificate</b>", st["Title"]),
             Paragraph(f"Certificate {sample.code} · {sample.created_at:%d %b %Y %H:%M}", st["Normal"]),
             Spacer(1, 8)]
    rows = [["Sample", sample.sample_type], ["Declared karat", sample.declared_karat or "—"],
            ["Customer", sample.customer_ref or "—"], ["Operator", sample.operator or "—"],
            ["Verdict", d["verdict"]], ["Estimated purity", f'{d["purity"]} %' if d.get("purity") else "—"],
            ["Karat", d.get("karat") or "—"], ["Conductivity (high f)", f'{d["iacs_hi"]} %IACS ({d["ms_per_m"]} MS/m)'],
            ["Conductivity (low f)", f'{d["iacs_lo"]} %IACS' if d.get("iacs_lo") is not None else "—"],
            ["Plating check", "Possible plating" if d["plating_detected"] else "No plating detected"],
            ["Reference band", d.get("band") or "No match"], ["Confidence", f'{d["confidence"]} %']]
    t = Table(rows, colWidths=[55*mm, 110*mm])
    t.setStyle(TableStyle([("FONTNAME", (0,0), (0,-1), "Helvetica-Bold"), ("TEXTCOLOR", (0,0), (-1,-1), INK),
                           ("LINEBELOW", (0,0), (-1,-1), 0.3, colors.lightgrey), ("BOTTOMPADDING", (0,0), (-1,-1), 6)]))
    story += [t, Spacer(1, 10), Paragraph("<b>Scan points</b>", st["Heading3"])]
    sp = [["Spot", "Δf high (Hz)", "Δf low (Hz)", "Used"]] + \
         [[s.label, f"{s.df_hi:.0f}", "—" if s.df_lo is None else f"{s.df_lo:.0f}", "No" if s.excluded else "Yes"] for s in sample.spots]
    t2 = Table(sp, colWidths=[40*mm, 40*mm, 40*mm, 30*mm])
    t2.setStyle(TableStyle([("BACKGROUND", (0,0), (-1,0), GOLD), ("TEXTCOLOR", (0,0), (-1,0), colors.white),
                            ("GRID", (0,0), (-1,-1), 0.3, colors.lightgrey)]))
    story += [t2, Spacer(1, 10)]
    if d["reasons"]:
        story.append(Paragraph("<b>Notes:</b> " + "; ".join(d["reasons"]), st["Normal"]))
    story += [Spacer(1, 14), Paragraph(f"<font size=8>Certificate hash: {result.cert_hash}</font>", st["Normal"])]
    doc.build(story)
    return buf.getvalue()
