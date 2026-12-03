# AurumNDT — Eddy Current Test Website: Complete Build Guide

**Project:** To explore new/alternative assaying methods to the fire assay method for testing of gold jewellery and artefacts through non-destructive testing (Batch B13)

**What you will build:** a web application that reads the eddy current probe, converts the readings into electrical conductivity (%IACS), checks for gold plating, matches the sample to a karat band, combines it with the density inputs, and produces a PDF test certificate.

**Website 2 (digital gold)** is planned as Part B at the end. Build Website 1 first.

> Every file in this guide was built and tested together: backend API, analysis tests and frontend build. If you copy the files exactly, the app will run.

---

## 0. Overview

| Layer | Technology | Job |
|---|---|---|
| Device | Arduino / ESP32 + your eddy current coil | Prints oscillator frequency as JSON over USB |
| Browser ↔ device | Web Serial API (Chrome / Edge) | Reads the USB data directly in the website |
| Frontend | React + Vite | Pages: Dashboard, New test, Result, History, Calibration, Settings |
| Backend | Python FastAPI | Stores data, runs the analysis, makes the PDF |
| Analysis | NumPy | Δf → %IACS calibration, plating check, density purity, verdict |
| Database | SQLite (one file: `aurumndt.db`) | Samples, spots, results, calibration, bands |
| Report | ReportLab | PDF certificate |

**Test flow the operator follows**

1. **New test → Step 1:** enter the sample details and the density inputs by hand (weight in air, weight in water, water temperature). The density inputs are used in the calculation but **are not shown on the result page**.
2. **New test → Step 2:** connect the device, capture the baseline with the probe in air, then capture 3–5 spots on the sample. Without the device, type Δf values in by hand.
3. **Analyse:** the result page shows conductivity, the frequency comparison (plating check), the reference bands, the verdict and the scan points. **There is no live signal graph.**
4. **Download PDF report.**

Put the mockup image `app1-eddy.png` in `docs/` so you can compare your screens with it.

---

## 1. Install these first

| Tool | Version | Check with |
|---|---|---|
| Python | 3.11 or newer | `python --version` |
| Node.js | 20 or newer | `node --version` |
| VS Code | latest | — |
| Google Chrome or Edge | latest | Web Serial works only in these |
| Arduino IDE | 2.x | for the firmware |

VS Code extensions (optional but helpful): **Python**, **Pylance**, **ES7+ React snippets**, **Prettier**.

---

## 2. Folder structure

```
aurumndt/
├── backend/
│   ├── app/
│   │   ├── __init__.py        (empty file)
│   │   ├── analysis.py        ← all the maths
│   │   ├── database.py
│   │   ├── models.py          ← database tables
│   │   ├── schemas.py         ← request/response shapes
│   │   ├── report.py          ← PDF certificate
│   │   └── main.py            ← API endpoints
│   ├── tests/
│   │   └── test_analysis.py
│   └── requirements.txt
├── web/                       ← React app (created by Vite in Step 4)
│   ├── vite.config.js
│   ├── index.html
│   └── src/
│       ├── main.jsx
│       ├── App.jsx
│       ├── index.css
│       ├── api.js
│       ├── serial.js
│       ├── components/BandBar.jsx
│       └── pages/
│           ├── Dashboard.jsx
│           ├── NewTest.jsx
│           ├── Result.jsx
│           ├── History.jsx
│           ├── Calibration.jsx
│           └── Settings.jsx
├── firmware/
│   └── aurumndt.ino
└── docs/
    └── app1-eddy.png          ← the mockup
```

---

## 3. Step 1 — Create the project and the Python environment

Open a terminal in VS Code (**Terminal → New Terminal**):

```bash
mkdir aurumndt && cd aurumndt
mkdir -p backend/app backend/tests firmware docs
cd backend
python -m venv .venv
# Windows:
.venv\Scripts\activate
# macOS / Linux:
source .venv/bin/activate
```

Create `backend/requirements.txt`:

```text
fastapi>=0.115
uvicorn[standard]>=0.30
sqlalchemy>=2.0
pydantic>=2.7
numpy>=1.26
reportlab>=4.0
httpx>=0.27
pytest>=8.0
```
Install:

```bash
pip install -r requirements.txt
```

Create an empty file `backend/app/__init__.py`.

---

## 4. Step 2 — Backend files

### 4.1 `backend/app/analysis.py` — the maths

This file has no web code, so you can test it on its own. It contains:

- **Water density at temperature T**, used for an accurate Archimedes density.
- **Density → purity:** a two-component mixing model, `1/ρ = x/ρAu + (1−x)/ρbase`, followed by your **correction equation** `purity = a·raw + b`.
- **Calibration:** a straight-line fit `%IACS = m·Δf + c`, made from reference samples.
- **Plating check:** compares the conductivity at the high frequency (surface) with the low frequency (deeper). A difference above 8 % means possible plating.
- **Homogeneity:** the spot-to-spot coefficient of variation. Above 5 % suggests solder or filler.
- **Fusion:** combines everything into PASS or FLAG, with reasons and a confidence score.

```python
"""Pure analysis functions — no web / DB code here, so they are easy to unit-test."""
from __future__ import annotations
import hashlib, json, statistics
import numpy as np

RHO_AU = 19.32          # g/cm3, pure gold
RHO_BASE = 9.70         # g/cm3, typical Ag+Cu alloying mix (tune with calibration)
PLATING_THRESHOLD = 8.0 # % difference between high- and low-frequency conductivity
HOMOGENEITY_LIMIT = 5.0 # % coefficient of variation across spots
KARAT_TABLE = [(95.8, "24K"), (87.5, "22K"), (79.2, "20K"), (68.8, "18K"), (50.0, "14K")]  # midpoints between nominal purities

def water_density(temp_c: float) -> float:
    """Density of water (g/cm3) at temp_c, Tanaka-style approximation."""
    t = temp_c
    return 1 - ((t + 288.9414) / (508929.2 * (t + 68.12963))) * (t - 3.9863) ** 2

def sample_density(w_air: float, w_water: float, temp_c: float) -> float:
    if w_air <= w_water:
        raise ValueError("Weight in air must be greater than weight in water")
    return w_air / (w_air - w_water) * water_density(temp_c)

def density_purity(rho: float, a: float = 1.0, b: float = 0.0) -> float:
    """Gold mass fraction (%) from a two-component mixing model, then the project's
    linear correction equation  purity_corr = a*purity + b  (a, b from calibration)."""
    x = (1 / rho - 1 / RHO_BASE) / (1 / RHO_AU - 1 / RHO_BASE)
    return float(np.clip(a * x * 100 + b, 0, 100))

def karat_of(purity: float) -> str:
    for lim, k in KARAT_TABLE:
        if purity >= lim:
            return k
    return "Below 14K"

def fit_calibration(points: list[tuple[float, float]], degree: int = 1) -> list[float]:
    """points = [(delta_f_hz, known_iacs), ...] -> polynomial coefficients (highest power first)."""
    if len(points) < degree + 1:
        raise ValueError(f"Need at least {degree + 1} calibration points")
    x, y = zip(*points)
    return [float(c) for c in np.polyfit(x, y, degree)]

def to_iacs(delta_f: float, coeffs: list[float]) -> float:
    return float(np.polyval(coeffs, delta_f))

def match_band(iacs: float, bands: list[dict]) -> str | None:
    for b in bands:
        if b["min_iacs"] <= iacs <= b["max_iacs"]:
            return b["name"]
    return None

def analyse(spots: list[dict], coeffs_hi: list[float], coeffs_lo: list[float] | None,
            bands: list[dict], density: dict | None, correction=(1.0, 0.0)) -> dict:
    """spots: [{"df_hi": -408, "df_lo": -334, "excluded": False}, ...]"""
    used = [s for s in spots if not s.get("excluded")]
    if not used:
        raise ValueError("No spots to analyse")
    hi = [to_iacs(s["df_hi"], coeffs_hi) for s in used]
    iacs_hi = statistics.mean(hi)
    cv = statistics.pstdev(hi) / iacs_hi * 100 if iacs_hi else 0.0

    iacs_lo = plating_diff = None
    plating = False
    if coeffs_lo and all(s.get("df_lo") is not None for s in used):
        iacs_lo = statistics.mean(to_iacs(s["df_lo"], coeffs_lo) for s in used)
        plating_diff = abs(iacs_hi - iacs_lo) / ((iacs_hi + iacs_lo) / 2) * 100
        plating = plating_diff > PLATING_THRESHOLD

    band = match_band(iacs_hi, bands)
    res = {"iacs_hi": round(iacs_hi, 2), "iacs_lo": None if iacs_lo is None else round(iacs_lo, 2),
           "ms_per_m": round(iacs_hi * 0.58, 2), "spot_cv": round(cv, 2),
           "homogeneous": cv < HOMOGENEITY_LIMIT, "plating_diff": None if plating_diff is None else round(plating_diff, 2),
           "plating_detected": plating, "band": band}

    purity = karat = None
    if density:
        rho = sample_density(density["w_air"], density["w_water"], density["temp_c"])
        purity = density_purity(rho, *correction)
        karat = karat_of(purity)
        res["density"] = round(rho, 3)

    # Fusion & verdict
    reasons = []
    if plating: reasons.append("Possible plating: surface and depth readings differ")
    if not res["homogeneous"]: reasons.append("Readings vary between spots (solder / filler?)")
    if band is None: reasons.append("Conductivity outside every reference band")
    if karat and band and band.split()[0] != karat and "plated" not in band.lower():
        reasons.append(f"Density says {karat} but eddy current says {band}")
    if band and "plated" in band.lower(): reasons.append("Conductivity matches plated reference")
    res.update(purity=None if purity is None else round(purity, 1), karat=karat or band,
               verdict="PASS" if not reasons else "FLAG", reasons=reasons,
               confidence=max(40, 95 - 15 * len(reasons) - (0 if density else 10)))
    return res

def certificate_hash(payload: dict) -> str:
    return hashlib.sha256(json.dumps(payload, sort_keys=True, default=str).encode()).hexdigest()
```
### 4.2 `backend/app/database.py`

```python
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker, DeclarativeBase

DATABASE_URL = "sqlite:///./aurumndt.db"
engine = create_engine(DATABASE_URL, connect_args={"check_same_thread": False})
SessionLocal = sessionmaker(bind=engine, autoflush=False)

class Base(DeclarativeBase):
    pass

def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
```
### 4.3 `backend/app/models.py` — database tables

```python
from datetime import datetime
from sqlalchemy import String, Float, Integer, Boolean, DateTime, ForeignKey, JSON
from sqlalchemy.orm import Mapped, mapped_column, relationship
from .database import Base

class Sample(Base):
    __tablename__ = "samples"
    id: Mapped[int] = mapped_column(primary_key=True)
    code: Mapped[str] = mapped_column(String(20), unique=True)        # GT-2026-0142
    sample_type: Mapped[str] = mapped_column(String(40))              # Bangle, Ring, Coin...
    declared_karat: Mapped[str | None] = mapped_column(String(10))
    customer_ref: Mapped[str | None] = mapped_column(String(60))
    hallmark: Mapped[str | None] = mapped_column(String(40))
    operator: Mapped[str | None] = mapped_column(String(60))
    # Density inputs — entered manually, used in calculation, NOT shown on the result page
    w_air: Mapped[float | None] = mapped_column(Float)
    w_water: Mapped[float | None] = mapped_column(Float)
    water_temp: Mapped[float | None] = mapped_column(Float)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.now)
    spots: Mapped[list["Spot"]] = relationship(back_populates="sample", cascade="all, delete-orphan")
    result: Mapped["Result | None"] = relationship(back_populates="sample", uselist=False, cascade="all, delete-orphan")

class Spot(Base):
    __tablename__ = "spots"
    id: Mapped[int] = mapped_column(primary_key=True)
    sample_id: Mapped[int] = mapped_column(ForeignKey("samples.id"))
    label: Mapped[str] = mapped_column(String(30))                    # "1", "5 (clasp)"
    df_hi: Mapped[float] = mapped_column(Float)                       # Δf at high frequency (Hz)
    df_lo: Mapped[float | None] = mapped_column(Float)                # Δf at low frequency (Hz)
    amplitude: Mapped[float | None] = mapped_column(Float)
    excluded: Mapped[bool] = mapped_column(Boolean, default=False)
    sample: Mapped[Sample] = relationship(back_populates="spots")

class Result(Base):
    __tablename__ = "results"
    id: Mapped[int] = mapped_column(primary_key=True)
    sample_id: Mapped[int] = mapped_column(ForeignKey("samples.id"), unique=True)
    data: Mapped[dict] = mapped_column(JSON)                          # full output of analyse()
    verdict: Mapped[str] = mapped_column(String(10))
    cert_hash: Mapped[str] = mapped_column(String(64))
    created_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.now)
    sample: Mapped[Sample] = relationship(back_populates="result")

class CalibrationPoint(Base):
    __tablename__ = "calibration_points"
    id: Mapped[int] = mapped_column(primary_key=True)
    reference_name: Mapped[str] = mapped_column(String(40))           # "22K ref coin #2"
    known_iacs: Mapped[float] = mapped_column(Float)
    df_hi: Mapped[float] = mapped_column(Float)
    df_lo: Mapped[float | None] = mapped_column(Float)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.now)

class Band(Base):
    __tablename__ = "bands"
    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String(40))                     # "22K", "Gold-plated brass"
    min_iacs: Mapped[float] = mapped_column(Float)
    max_iacs: Mapped[float] = mapped_column(Float)

class Setting(Base):
    __tablename__ = "settings"
    key: Mapped[str] = mapped_column(String(40), primary_key=True)
    value: Mapped[str] = mapped_column(String(200))
```
### 4.4 `backend/app/schemas.py`

```python
from datetime import datetime
from pydantic import BaseModel, Field

class SampleCreate(BaseModel):
    sample_type: str
    declared_karat: str | None = None
    customer_ref: str | None = None
    hallmark: str | None = None
    operator: str | None = None
    w_air: float | None = Field(None, gt=0)
    w_water: float | None = Field(None, gt=0)
    water_temp: float | None = 27.0

class SpotIn(BaseModel):
    label: str
    df_hi: float
    df_lo: float | None = None
    amplitude: float | None = None
    excluded: bool = False

class SpotOut(SpotIn):
    id: int
    model_config = {"from_attributes": True}

class SampleOut(BaseModel):
    id: int
    code: str
    sample_type: str
    declared_karat: str | None
    customer_ref: str | None
    hallmark: str | None
    operator: str | None
    created_at: datetime
    spots: list[SpotOut] = []
    model_config = {"from_attributes": True}

class CalibrationIn(BaseModel):
    reference_name: str
    known_iacs: float
    df_hi: float
    df_lo: float | None = None

class BandIn(BaseModel):
    name: str
    min_iacs: float
    max_iacs: float
```
### 4.5 `backend/app/report.py` — PDF certificate

```python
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
```
### 4.6 `backend/app/main.py` — API endpoints

| Method | URL | What it does |
|---|---|---|
| POST | `/api/samples` | Create a sample (details + density inputs) |
| GET | `/api/samples`, `/api/samples/{id}` | List / read samples |
| POST | `/api/samples/{id}/spots` | Save one scan spot (Δf high, Δf low) |
| PATCH / DELETE | `/api/spots/{id}` | Exclude / remove a spot |
| POST | `/api/samples/{id}/analyse` | Run the analysis and save the result |
| GET | `/api/samples/{id}/result` | Read the saved result |
| GET | `/api/samples/{id}/report.pdf` | Download the certificate |
| GET / POST / DELETE | `/api/calibration` | Calibration points + current fit |
| GET / POST / PUT | `/api/bands` | Reference bands (%IACS ranges) |
| GET / PUT | `/api/settings` | Density correction equation a, b |
| GET | `/api/stats` | Dashboard numbers |

```python
from contextlib import asynccontextmanager
from datetime import datetime
from fastapi import FastAPI, Depends, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import Response
from sqlalchemy import select, func
from sqlalchemy.orm import Session

from . import models, schemas, analysis
from .database import engine, get_db, Base, SessionLocal
from .report import build_pdf

DEFAULT_BANDS = [("24K", 65, 72), ("22K", 12.5, 17.5), ("18K", 8, 12.4), ("Gold-plated brass", 26, 32)]

@asynccontextmanager
async def lifespan(app: FastAPI):
    Base.metadata.create_all(engine)
    with SessionLocal() as db:
        if not db.scalar(select(func.count(models.Band.id))):
            db.add_all(models.Band(name=n, min_iacs=a, max_iacs=b) for n, a, b in DEFAULT_BANDS)
            db.commit()
    yield

app = FastAPI(title="AurumNDT API", lifespan=lifespan)
app.add_middleware(CORSMiddleware, allow_origins=["http://localhost:5173"], allow_methods=["*"], allow_headers=["*"])

# ---------- helpers ----------
def get_sample(db: Session, sample_id: int) -> models.Sample:
    s = db.get(models.Sample, sample_id)
    if not s:
        raise HTTPException(404, "Sample not found")
    return s

def current_calibration(db: Session):
    pts = db.scalars(select(models.CalibrationPoint)).all()
    if len(pts) < 2:
        raise HTTPException(400, "Add at least 2 calibration points first (Calibration page)")
    hi = analysis.fit_calibration([(p.df_hi, p.known_iacs) for p in pts])
    lo_pts = [(p.df_lo, p.known_iacs) for p in pts if p.df_lo is not None]
    lo = analysis.fit_calibration(lo_pts) if len(lo_pts) >= 2 else None
    return hi, lo

def correction(db: Session):
    a = db.get(models.Setting, "corr_a"); b = db.get(models.Setting, "corr_b")
    return (float(a.value) if a else 1.0, float(b.value) if b else 0.0)

# ---------- samples ----------
@app.post("/api/samples", response_model=schemas.SampleOut)
def create_sample(body: schemas.SampleCreate, db: Session = Depends(get_db)):
    n = (db.scalar(select(func.count(models.Sample.id))) or 0) + 1
    s = models.Sample(code=f"GT-{datetime.now().year}-{n:04d}", **body.model_dump())
    db.add(s); db.commit(); db.refresh(s)
    return s

@app.get("/api/samples", response_model=list[schemas.SampleOut])
def list_samples(db: Session = Depends(get_db)):
    return db.scalars(select(models.Sample).order_by(models.Sample.id.desc())).all()

@app.get("/api/samples/{sample_id}", response_model=schemas.SampleOut)
def read_sample(sample_id: int, db: Session = Depends(get_db)):
    return get_sample(db, sample_id)

@app.delete("/api/samples/{sample_id}")
def delete_sample(sample_id: int, db: Session = Depends(get_db)):
    db.delete(get_sample(db, sample_id)); db.commit()
    return {"ok": True}

# ---------- spots (eddy current readings) ----------
@app.post("/api/samples/{sample_id}/spots", response_model=schemas.SpotOut)
def add_spot(sample_id: int, body: schemas.SpotIn, db: Session = Depends(get_db)):
    get_sample(db, sample_id)
    sp = models.Spot(sample_id=sample_id, **body.model_dump())
    db.add(sp); db.commit(); db.refresh(sp)
    return sp

@app.patch("/api/spots/{spot_id}", response_model=schemas.SpotOut)
def toggle_spot(spot_id: int, excluded: bool, db: Session = Depends(get_db)):
    sp = db.get(models.Spot, spot_id)
    if not sp: raise HTTPException(404, "Spot not found")
    sp.excluded = excluded; db.commit(); db.refresh(sp)
    return sp

@app.delete("/api/spots/{spot_id}")
def delete_spot(spot_id: int, db: Session = Depends(get_db)):
    sp = db.get(models.Spot, spot_id)
    if not sp: raise HTTPException(404, "Spot not found")
    db.delete(sp); db.commit()
    return {"ok": True}

# ---------- analysis / result ----------
@app.post("/api/samples/{sample_id}/analyse")
def run_analysis(sample_id: int, db: Session = Depends(get_db)):
    s = get_sample(db, sample_id)
    if not s.spots:
        raise HTTPException(400, "Record at least one scan spot")
    hi, lo = current_calibration(db)
    bands = [{"name": b.name, "min_iacs": b.min_iacs, "max_iacs": b.max_iacs} for b in db.scalars(select(models.Band))]
    density = ({"w_air": s.w_air, "w_water": s.w_water, "temp_c": s.water_temp or 27.0}
               if s.w_air and s.w_water else None)
    spots = [{"df_hi": p.df_hi, "df_lo": p.df_lo, "excluded": p.excluded} for p in s.spots]
    try:
        data = analysis.analyse(spots, hi, lo, bands, density, correction(db))
    except ValueError as e:
        raise HTTPException(400, str(e))
    data["spot_iacs"] = [round(analysis.to_iacs(p.df_hi, hi), 2) for p in s.spots]
    data["bands"] = bands
    data["avg_df_hi"] = round(sum(p["df_hi"] for p in spots) / len(spots), 1)
    lo_vals = [p["df_lo"] for p in spots if p["df_lo"] is not None]
    data["avg_df_lo"] = round(sum(lo_vals) / len(lo_vals), 1) if lo_vals else None
    h = analysis.certificate_hash({"code": s.code, "spots": spots, "data": data})
    if s.result:
        s.result.data, s.result.verdict, s.result.cert_hash = data, data["verdict"], h
    else:
        db.add(models.Result(sample_id=s.id, data=data, verdict=data["verdict"], cert_hash=h))
    db.commit()
    return {"sample_id": s.id, "code": s.code, "cert_hash": h, **data}

@app.get("/api/samples/{sample_id}/result")
def get_result(sample_id: int, db: Session = Depends(get_db)):
    s = get_sample(db, sample_id)
    if not s.result: raise HTTPException(404, "Not analysed yet")
    return {"sample_id": s.id, "code": s.code, "cert_hash": s.result.cert_hash, **s.result.data}

@app.get("/api/samples/{sample_id}/report.pdf")
def report(sample_id: int, db: Session = Depends(get_db)):
    s = get_sample(db, sample_id)
    if not s.result: raise HTTPException(404, "Not analysed yet")
    return Response(build_pdf(s, s.result), media_type="application/pdf",
                    headers={"Content-Disposition": f'attachment; filename="{s.code}.pdf"'})

# ---------- calibration & bands ----------
@app.get("/api/calibration")
def list_calibration(db: Session = Depends(get_db)):
    pts = db.scalars(select(models.CalibrationPoint)).all()
    fit = None
    if len(pts) >= 2:
        hi, lo = current_calibration(db)
        fit = {"hi": hi, "lo": lo}
    return {"points": [{"id": p.id, "reference_name": p.reference_name, "known_iacs": p.known_iacs,
                        "df_hi": p.df_hi, "df_lo": p.df_lo} for p in pts], "fit": fit}

@app.post("/api/calibration")
def add_calibration(body: schemas.CalibrationIn, db: Session = Depends(get_db)):
    db.add(models.CalibrationPoint(**body.model_dump())); db.commit()
    return list_calibration(db)

@app.delete("/api/calibration/{pid}")
def delete_calibration(pid: int, db: Session = Depends(get_db)):
    p = db.get(models.CalibrationPoint, pid)
    if p: db.delete(p); db.commit()
    return {"ok": True}

@app.get("/api/bands")
def list_bands(db: Session = Depends(get_db)):
    return [{"id": b.id, "name": b.name, "min_iacs": b.min_iacs, "max_iacs": b.max_iacs} for b in db.scalars(select(models.Band))]

@app.put("/api/bands/{bid}")
def update_band(bid: int, body: schemas.BandIn, db: Session = Depends(get_db)):
    b = db.get(models.Band, bid)
    if not b: raise HTTPException(404, "Band not found")
    b.name, b.min_iacs, b.max_iacs = body.name, body.min_iacs, body.max_iacs; db.commit()
    return {"ok": True}

@app.post("/api/bands")
def add_band(body: schemas.BandIn, db: Session = Depends(get_db)):
    db.add(models.Band(**body.model_dump())); db.commit()
    return {"ok": True}

# ---------- dashboard ----------
@app.get("/api/stats")
def stats(db: Session = Depends(get_db)):
    results = db.scalars(select(models.Result)).all()
    today = [r for r in results if r.created_at.date() == datetime.now().date()]
    return {"total_tests": len(results), "today": len(today),
            "passed": sum(r.verdict == "PASS" for r in results),
            "flagged": sum(r.verdict == "FLAG" for r in results),
            "plating_flags": sum(bool(r.data.get("plating_detected")) for r in results)}

# ---------- settings (density correction equation: purity = a * raw + b) ----------
@app.get("/api/settings")
def get_settings(db: Session = Depends(get_db)):
    a, b = correction(db)
    return {"corr_a": a, "corr_b": b}

@app.put("/api/settings")
def put_settings(body: dict, db: Session = Depends(get_db)):
    for k in ("corr_a", "corr_b"):
        if k in body:
            db.merge(models.Setting(key=k, value=str(float(body[k]))))
    db.commit()
    return get_settings(db)
```
---

## 5. Step 3 — Run and check the backend

From the `backend` folder, with the venv active:

```bash
uvicorn app.main:app --reload --port 8000
```

Open **http://localhost:8000/docs**. FastAPI shows every endpoint there, and you can try them in the browser. The file `aurumndt.db` is created automatically, along with 4 default bands.

Now add the unit tests in `backend/tests/test_analysis.py`:

```python
# Run with:  python -m pytest -q    (from the backend folder)
from app.analysis import analyse, fit_calibration, sample_density, density_purity, karat_of

C_HI = fit_calibration([(-1800, 70.0), (-410, 15.8), (-300, 11.0), (-720, 29.0)])
C_LO = fit_calibration([(-1470, 70.0), (-336, 15.8), (-245, 11.0), (-590, 29.0)])
BANDS = [{"name": "24K", "min_iacs": 65, "max_iacs": 72}, {"name": "22K", "min_iacs": 12.5, "max_iacs": 17.5},
         {"name": "18K", "min_iacs": 8, "max_iacs": 12.4}, {"name": "Gold-plated brass", "min_iacs": 26, "max_iacs": 32}]

def test_density_22k():
    rho = sample_density(18.42, 17.38, 28)
    assert 17.5 < rho < 17.8
    assert karat_of(density_purity(rho)) == "22K"

def test_solid_22k_passes():
    spots = [{"df_hi": h, "df_lo": l} for h, l in [(-408, -334), (-419, -341), (-410, -336)]]
    r = analyse(spots, C_HI, C_LO, BANDS, {"w_air": 18.42, "w_water": 17.38, "temp_c": 28})
    assert r["verdict"] == "PASS" and r["band"] == "22K" and not r["plating_detected"]

def test_plating_is_flagged():
    spots = [{"df_hi": -410, "df_lo": -590}] * 3   # surface looks like 22K, depth looks like brass
    r = analyse(spots, C_HI, C_LO, BANDS, None)
    assert r["plating_detected"] and r["verdict"] == "FLAG"
```
Run them from the `backend` folder:

```bash
python -m pytest -q
```

Expected output: `3 passed`. If pytest can't find `app`, add an empty file `backend/tests/__init__.py`, or run `python -m pytest -q tests`.

---

## 6. Step 4 — Create the React app

Open a **second terminal** and go to the `aurumndt` folder:

```bash
npm create vite@latest web -- --template react
cd web
npm install
npm install react-router-dom
```

Delete the files you won't use: `src/App.css` and the `src/assets` folder.

In `web/index.html`, change the title to `<title>AurumNDT — Eddy Current Console</title>`.

---

## 7. Step 5 — Frontend files

### 7.1 `web/vite.config.js` — forwards `/api` to the backend

```js
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// /api calls are forwarded to the FastAPI backend on port 8000
export default defineConfig({
  plugins: [react()],
  server: { proxy: { '/api': 'http://localhost:8000' } },
})
```
### 7.2 `web/src/main.jsx`

```jsx
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import './index.css'
import App from './App.jsx'

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <BrowserRouter><App /></BrowserRouter>
  </StrictMode>,
)
```
### 7.3 `web/src/index.css` — design (same colours as the mockup)

```css
:root {
  --ink: #121a2b; --mut: #667085; --line: #e3e6ec; --bg: #f4f5f8; --card: #fff;
  --acc: #1f4e9e; --accl: #e9f0fb; --gold: #b7860c; --goldl: #fbf3dc;
  --ok: #13795b; --okl: #e3f5ee; --warn: #b54708; --warnl: #fef0e4;
  --side: #0f1729; --side2: #1d2840;
}
* { box-sizing: border-box; margin: 0; padding: 0; }
body { font-family: Inter, system-ui, sans-serif; background: var(--bg); color: var(--ink); }
.num { font-variant-numeric: tabular-nums; }
.mono { font-family: 'DejaVu Sans Mono', ui-monospace, monospace; }
a { color: inherit; text-decoration: none; }

/* layout */
.shell { display: flex; min-height: 100vh; }
aside { width: 232px; background: var(--side); color: #c9d1e4; padding: 22px 16px; display: flex; flex-direction: column; position: sticky; top: 0; height: 100vh; }
.logo { display: flex; align-items: center; gap: 10px; color: #fff; font-weight: 700; font-size: 17px; margin-bottom: 28px; }
.logo i { width: 30px; height: 30px; border-radius: 8px; background: linear-gradient(135deg, #e7c25a, #a8740a); }
.logo small { display: block; font-weight: 500; font-size: 11px; color: #8d98b3; }
nav a { display: flex; align-items: center; gap: 10px; padding: 9px 11px; border-radius: 7px; font-size: 14px; margin-bottom: 2px; }
nav a::before { content: ""; width: 7px; height: 7px; border-radius: 50%; background: #3b4763; }
nav a.active { background: var(--side2); color: #fff; }
nav a.active::before { background: #e7c25a; }
.dev { margin-top: auto; background: #17213a; border-radius: 9px; padding: 12px; font-size: 12px; line-height: 1.6; }
.dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; background: #e5484d; margin-right: 6px; }
.dot.on { background: #33c48d; }
main { flex: 1; padding: 22px 26px; display: flex; flex-direction: column; gap: 16px; min-width: 0; }

/* common */
.top { display: flex; align-items: flex-end; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
.crumb { font-size: 12.5px; color: var(--mut); }
h1 { font-size: 23px; letter-spacing: -.3px; margin-top: 3px; }
h1 span { font-weight: 500; color: var(--mut); font-size: 16px; margin-left: 8px; }
.btns { display: flex; gap: 10px; flex-wrap: wrap; }
.btn { padding: 9px 15px; border-radius: 8px; font-size: 13.5px; font-weight: 600; border: 1px solid var(--line); background: #fff; cursor: pointer; font-family: inherit; color: var(--ink); }
.btn:disabled { opacity: .5; cursor: not-allowed; }
.btn.p { background: var(--acc); color: #fff; border-color: var(--acc); }
.btn.g { background: var(--gold); color: #fff; border-color: var(--gold); }
.btn.sm { padding: 5px 10px; font-size: 12px; }
.card { background: var(--card); border: 1px solid var(--line); border-radius: 12px; padding: 15px 17px; }
.card h2 { font-size: 14.5px; display: flex; justify-content: space-between; align-items: center; margin-bottom: 10px; }
.card h2 em { font-style: normal; font-size: 11.5px; font-weight: 500; color: var(--mut); }
.kpis { display: grid; grid-template-columns: repeat(4, 1fr); gap: 12px; }
.k { background: var(--card); border: 1px solid var(--line); border-radius: 11px; padding: 13px 15px; }
.k .l { font-size: 12px; color: var(--mut); }
.k .v { font-size: 25px; font-weight: 700; margin-top: 4px; letter-spacing: -.4px; }
.k .v small { font-size: 13px; font-weight: 500; color: var(--mut); margin-left: 3px; }
.k .s { font-size: 11.5px; color: var(--mut); margin-top: 2px; }
.grid2 { display: grid; grid-template-columns: 1.55fr 1fr; gap: 14px; align-items: start; }
.col { display: flex; flex-direction: column; gap: 14px; }
.pill { font-size: 11px; font-weight: 700; padding: 3px 8px; border-radius: 20px; display: inline-block; }
.pill.ok { background: var(--okl); color: var(--ok); }
.pill.w { background: var(--warnl); color: var(--warn); }
table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
th { text-align: left; color: var(--mut); font-weight: 500; font-size: 11.5px; padding: 6px 4px; border-bottom: 1px solid var(--line); }
td { padding: 7px 4px; border-bottom: 1px solid #f0f1f4; }
tr.hl td { background: var(--goldl); font-weight: 600; }
.fields { display: grid; grid-template-columns: repeat(4, 1fr); gap: 12px; }
.f label { display: block; font-size: 11.5px; color: var(--mut); margin-bottom: 4px; }
.f input, .f select { width: 100%; padding: 8px 10px; border: 1px solid var(--line); border-radius: 7px; font: inherit; font-size: 13.5px; background: #fff; }
.info { display: grid; grid-template-columns: repeat(4, 1fr); gap: 12px; font-size: 12.5px; }
.info div div { color: var(--mut); font-size: 11.5px; }
.err { background: var(--warnl); color: var(--warn); padding: 10px 12px; border-radius: 8px; font-size: 13px; }
.note { font-size: 12px; color: var(--mut); }

/* result page */
.verdict { background: linear-gradient(160deg, #fffaf0, #fbf1d6); border-color: #ecd9a2; }
.big { font-size: 44px; font-weight: 800; letter-spacing: -1px; color: #7a5704; }
.chk { display: flex; justify-content: space-between; font-size: 13px; padding: 8px 0; border-bottom: 1px dashed #e7d7a8; }
.chk:last-child { border: 0; }
.freq { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; }
.freq > div { border-radius: 10px; padding: 14px; }
.freq .fv { font-size: 26px; font-weight: 700; }
.banner { margin-top: 12px; font-size: 13px; padding: 10px 12px; border-radius: 8px; font-weight: 600; }
.banner.ok { background: var(--okl); color: var(--ok); }
.banner.w { background: var(--warnl); color: var(--warn); }

@media (max-width: 1100px) {
  .grid2 { grid-template-columns: 1fr; }
  .kpis, .fields, .info { grid-template-columns: repeat(2, 1fr); }
}
```
### 7.4 `web/src/api.js` — talks to the backend

```js
// Tiny wrapper around fetch for the FastAPI backend (proxied by Vite at /api)
async function req(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  })
  if (!res.ok) {
    let msg = res.statusText
    try { msg = (await res.json()).detail || msg } catch { /* not JSON */ }
    throw new Error(typeof msg === 'string' ? msg : JSON.stringify(msg))
  }
  return res.json()
}

export const api = {
  stats: () => req('GET', '/api/stats'),
  samples: () => req('GET', '/api/samples'),
  sample: (id) => req('GET', `/api/samples/${id}`),
  createSample: (b) => req('POST', '/api/samples', b),
  deleteSample: (id) => req('DELETE', `/api/samples/${id}`),
  addSpot: (id, b) => req('POST', `/api/samples/${id}/spots`, b),
  deleteSpot: (sid) => req('DELETE', `/api/spots/${sid}`),
  toggleSpot: (sid, excluded) => req('PATCH', `/api/spots/${sid}?excluded=${excluded}`),
  analyse: (id) => req('POST', `/api/samples/${id}/analyse`),
  result: (id) => req('GET', `/api/samples/${id}/result`),
  reportUrl: (id) => `/api/samples/${id}/report.pdf`,
  calibration: () => req('GET', '/api/calibration'),
  addCalibration: (b) => req('POST', '/api/calibration', b),
  deleteCalibration: (id) => req('DELETE', `/api/calibration/${id}`),
  bands: () => req('GET', '/api/bands'),
  addBand: (b) => req('POST', '/api/bands', b),
  updateBand: (id, b) => req('PUT', `/api/bands/${id}`, b),
  settings: () => req('GET', '/api/settings'),
  saveSettings: (b) => req('PUT', '/api/settings', b),
}
```
### 7.5 `web/src/serial.js` — reads the device over USB

The browser asks the user to choose the USB port, then reads one JSON line per reading. `captureAverage(10)` waits for 10 fresh readings and averages them. This replaces a live graph: you capture one steady value per spot.

```js
// Web Serial connection to the microcontroller (Chrome / Edge only).
// The firmware must print one JSON object per line, e.g.
//   {"f_hi":101234.5,"f_lo":20311.2,"amp":2.41}
// f_hi / f_lo = oscillator frequency (Hz) at the high / low test frequency.
// f_lo is optional (single-frequency hardware just omits it).

const state = { connected: false, port: null, last: null, error: null }
const listeners = new Set()
const notify = () => listeners.forEach((fn) => fn({ ...state }))

export const serialSupported = () => 'serial' in navigator
export const subscribe = (fn) => { listeners.add(fn); fn({ ...state }); return () => listeners.delete(fn) }
export const getState = () => ({ ...state })

let reader = null
let buffer = []      // recent readings, used by captureAverage()

export async function connect(baudRate = 115200) {
  state.error = null
  try {
    const port = await navigator.serial.requestPort()
    await port.open({ baudRate })
    state.port = port; state.connected = true; notify()
    readLoop(port)
  } catch (e) {
    state.error = e.message; notify()
  }
}

export async function disconnect() {
  try { await reader?.cancel() } catch { /* ignore */ }
  try { await state.port?.close() } catch { /* ignore */ }
  state.connected = false; state.port = null; notify()
}

async function readLoop(port) {
  const decoder = new TextDecoderStream()
  port.readable.pipeTo(decoder.writable).catch(() => {})
  reader = decoder.readable.getReader()
  let partial = ''
  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      partial += value
      const lines = partial.split('\n')
      partial = lines.pop()
      for (const line of lines) {
        try {
          const r = JSON.parse(line.trim())
          if (typeof r.f_hi === 'number') {
            state.last = r
            buffer.push(r); if (buffer.length > 200) buffer.shift()
            notify()
          }
        } catch { /* ignore non-JSON lines (debug prints) */ }
      }
    }
  } catch (e) {
    state.error = e.message
  }
  state.connected = false; notify()
}

// Wait for `n` fresh readings and return their average.
export function captureAverage(n = 10, timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    const start = buffer.length
    const t0 = Date.now()
    const timer = setInterval(() => {
      const fresh = buffer.slice(start)
      if (fresh.length >= n) {
        clearInterval(timer)
        const avg = (k) => {
          const v = fresh.map((r) => r[k]).filter((x) => typeof x === 'number')
          return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null
        }
        resolve({ f_hi: avg('f_hi'), f_lo: avg('f_lo'), amp: avg('amp') })
      } else if (Date.now() - t0 > timeoutMs) {
        clearInterval(timer); reject(new Error('No readings from the device — check the cable and baud rate'))
      }
    }, 100)
  })
}
```
### 7.6 `web/src/App.jsx` — layout, sidebar and routes

```jsx
import { useEffect, useState } from 'react'
import { NavLink, Route, Routes } from 'react-router-dom'
import { subscribe, connect, disconnect, serialSupported } from './serial'
import Dashboard from './pages/Dashboard'
import NewTest from './pages/NewTest'
import Result from './pages/Result'
import History from './pages/History'
import Calibration from './pages/Calibration'
import Settings from './pages/Settings'

function DeviceBox() {
  const [s, setS] = useState({ connected: false })
  useEffect(() => subscribe(setS), [])
  return (
    <div className="dev">
      <span className={'dot' + (s.connected ? ' on' : '')} />
      <b style={{ color: '#fff' }}>{s.connected ? 'Probe connected' : 'Probe not connected'}</b><br />
      {s.last && <>Last f: {s.last.f_hi?.toFixed(0)} Hz{s.last.f_lo != null && ` / ${s.last.f_lo.toFixed(0)} Hz`}<br /></>}
      {s.error && <span style={{ color: '#f8a5a5' }}>{s.error}<br /></span>}
      {serialSupported() ? (
        <button className="btn sm" style={{ marginTop: 8 }} onClick={() => (s.connected ? disconnect() : connect())}>
          {s.connected ? 'Disconnect' : 'Connect device'}
        </button>
      ) : <span>Use Chrome/Edge for USB. Manual entry still works.</span>}
    </div>
  )
}

export default function App() {
  return (
    <div className="shell">
      <aside>
        <div className="logo"><i /><div>AurumNDT<small>Eddy Current Console</small></div></div>
        <nav>
          <NavLink to="/" end>Dashboard</NavLink>
          <NavLink to="/new">New test</NavLink>
          <NavLink to="/history">Sample history</NavLink>
          <NavLink to="/calibration">Calibration</NavLink>
          <NavLink to="/settings">Settings</NavLink>
        </nav>
        <DeviceBox />
      </aside>
      <main>
        <Routes>
          <Route path="/" element={<Dashboard />} />
          <Route path="/new" element={<NewTest />} />
          <Route path="/new/:id" element={<NewTest />} />
          <Route path="/results/:id" element={<Result />} />
          <Route path="/history" element={<History />} />
          <Route path="/calibration" element={<Calibration />} />
          <Route path="/settings" element={<Settings />} />
        </Routes>
      </main>
    </div>
  )
}
```
### 7.7 `web/src/components/BandBar.jsx` — the reference band scale

```jsx
// Horizontal 0–80 %IACS scale with the reference bands and a marker for this sample
const COLORS = ['#e5c25a', '#ecd38b', '#f6e7bf', '#f9d9c4', '#dfe7f5', '#e7dff5']

export default function BandBar({ bands, value, max = 80 }) {
  const x = (v) => 20 + (Math.min(v, max) / max) * 720
  return (
    <svg viewBox="0 0 760 120" width="100%" style={{ marginTop: 4 }}>
      <rect x="20" y="40" width="720" height="26" rx="5" fill="#f1f3f7" />
      {bands.map((b, i) => (
        <g key={b.name}>
          <rect x={x(b.min_iacs)} y="40" width={x(b.max_iacs) - x(b.min_iacs)} height="26"
            fill={/plated/i.test(b.name) ? '#f9d9c4' : COLORS[i % COLORS.length]} />
          <text x={(x(b.min_iacs) + x(b.max_iacs)) / 2} y={i % 2 ? 32 : 24} fontSize="11" textAnchor="middle"
            fill={/plated/i.test(b.name) ? '#b54708' : '#7a5704'}>{b.name}</text>
        </g>
      ))}
      {value != null && (
        <g>
          <line x1={x(value)} y1="34" x2={x(value)} y2="74" stroke="#121a2b" strokeWidth="2.5" />
          <polygon points={`${x(value) - 6},80 ${x(value) + 6},80 ${x(value)},72`} fill="#121a2b" />
          <text x={x(value)} y="96" fontSize="12" textAnchor="middle" fontWeight="700">{value} this sample</text>
        </g>
      )}
      {[0, 20, 40, 60, 80].map((t) => (
        <text key={t} x={x(t)} y="114" fontSize="10" fill="#8a93a6" textAnchor="middle">{t}</text>
      ))}
    </svg>
  )
}
```
### 7.8 `web/src/pages/Dashboard.jsx`

```jsx
import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { api } from '../api'

export default function Dashboard() {
  const [stats, setStats] = useState(null)
  const [samples, setSamples] = useState([])
  const [err, setErr] = useState('')
  useEffect(() => {
    api.stats().then(setStats).catch((e) => setErr(e.message))
    api.samples().then((s) => setSamples(s.slice(0, 8))).catch(() => {})
  }, [])
  return (
    <>
      <div className="top">
        <div><div className="crumb">Overview</div><h1>Dashboard</h1></div>
        <Link to="/new" className="btn p">+ New test</Link>
      </div>
      {err && <div className="err">Backend not reachable: {err}</div>}
      <div className="kpis num">
        <div className="k"><div className="l">Tests today</div><div className="v">{stats?.today ?? '–'}</div></div>
        <div className="k"><div className="l">Total tests</div><div className="v">{stats?.total_tests ?? '–'}</div></div>
        <div className="k"><div className="l">Passed</div><div className="v" style={{ color: 'var(--ok)' }}>{stats?.passed ?? '–'}</div></div>
        <div className="k"><div className="l">Flagged (incl. plating)</div><div className="v" style={{ color: 'var(--warn)' }}>{stats?.flagged ?? '–'}</div><div className="s">{stats?.plating_flags ?? 0} plating flags</div></div>
      </div>
      <div className="card">
        <h2>Recent samples <Link to="/history" className="note">View all →</Link></h2>
        <SampleTable samples={samples} />
      </div>
    </>
  )
}

export function SampleTable({ samples, onDelete }) {
  if (!samples.length) return <p className="note">No samples yet. Start with “New test”.</p>
  return (
    <table className="num">
      <thead><tr><th>Code</th><th>Type</th><th>Declared</th><th>Customer</th><th>Date</th><th>Spots</th><th></th></tr></thead>
      <tbody>
        {samples.map((s) => (
          <tr key={s.id}>
            <td><b>{s.code}</b></td><td>{s.sample_type}</td><td>{s.declared_karat || '—'}</td>
            <td>{s.customer_ref || '—'}</td><td>{new Date(s.created_at).toLocaleString()}</td><td>{s.spots.length}</td>
            <td style={{ textAlign: 'right' }}>
              <Link className="btn sm" to={`/results/${s.id}`}>Result</Link>{' '}
              <Link className="btn sm" to={`/new/${s.id}`}>Scan</Link>{' '}
              {onDelete && <button className="btn sm" onClick={() => onDelete(s.id)}>Delete</button>}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}
```
### 7.9 `web/src/pages/NewTest.jsx` — Step 1 (details + density inputs) and Step 2 (scan)

```jsx
import { useEffect, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { api } from '../api'
import { captureAverage, subscribe } from '../serial'

const EMPTY = { sample_type: 'Ring', declared_karat: '22K', customer_ref: '', hallmark: '', operator: '',
  w_air: '', w_water: '', water_temp: '27' }

export default function NewTest() {
  const { id } = useParams()
  const nav = useNavigate()
  const [form, setForm] = useState(EMPTY)
  const [sample, setSample] = useState(null)
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const [dev, setDev] = useState({ connected: false })
  const [baseline, setBaseline] = useState(null)       // {f_hi, f_lo} with probe in air
  const [manual, setManual] = useState({ label: '', df_hi: '', df_lo: '' })

  useEffect(() => subscribe(setDev), [])
  useEffect(() => { if (id) api.sample(id).then(setSample).catch((e) => setErr(e.message)) }, [id])
  const reload = () => api.sample(sample.id).then(setSample)
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value })

  const createSample = async (e) => {
    e.preventDefault(); setErr('')
    const num = (v) => (v === '' ? null : Number(v))
    try {
      const s = await api.createSample({ ...form, w_air: num(form.w_air), w_water: num(form.w_water), water_temp: num(form.water_temp) })
      setSample(s); nav(`/new/${s.id}`, { replace: true })
    } catch (e2) { setErr(e2.message) }
  }

  const run = async (fn) => { setBusy(true); setErr(''); try { await fn() } catch (e) { setErr(e.message) } finally { setBusy(false) } }

  const captureBaseline = () => run(async () => setBaseline(await captureAverage(10)))
  const captureSpot = () => run(async () => {
    if (!baseline) throw new Error('Capture the baseline (probe in air) first')
    const r = await captureAverage(10)
    await api.addSpot(sample.id, {
      label: String(sample.spots.length + 1),
      df_hi: +(r.f_hi - baseline.f_hi).toFixed(1),
      df_lo: r.f_lo != null && baseline.f_lo != null ? +(r.f_lo - baseline.f_lo).toFixed(1) : null,
      amplitude: r.amp,
    })
    await reload()
  })
  const addManual = () => run(async () => {
    if (manual.df_hi === '') throw new Error('Enter Δf at the high frequency')
    await api.addSpot(sample.id, { label: manual.label || String(sample.spots.length + 1),
      df_hi: Number(manual.df_hi), df_lo: manual.df_lo === '' ? null : Number(manual.df_lo) })
    setManual({ label: '', df_hi: '', df_lo: '' }); await reload()
  })
  const analyse = () => run(async () => { await api.analyse(sample.id); nav(`/results/${sample.id}`) })

  if (!sample) return (
    <>
      <div className="top"><div><div className="crumb">New test › Step 1 of 2</div><h1>Sample details</h1></div></div>
      {err && <div className="err">{err}</div>}
      <form className="card" onSubmit={createSample}>
        <h2>About the sample</h2>
        <div className="fields">
          <div className="f"><label>Sample type</label>
            <select value={form.sample_type} onChange={set('sample_type')}>
              {['Ring', 'Chain', 'Bangle', 'Earring', 'Pendant', 'Coin', 'Bar', 'Artefact', 'Other'].map((t) => <option key={t}>{t}</option>)}
            </select></div>
          <div className="f"><label>Declared karat</label>
            <select value={form.declared_karat} onChange={set('declared_karat')}>
              {['24K', '22K', '20K', '18K', '14K', 'Unknown'].map((t) => <option key={t}>{t}</option>)}
            </select></div>
          <div className="f"><label>Customer / owner ref.</label><input value={form.customer_ref} onChange={set('customer_ref')} /></div>
          <div className="f"><label>Hallmark seen</label><input placeholder="e.g. BIS 916" value={form.hallmark} onChange={set('hallmark')} /></div>
          <div className="f"><label>Operator</label><input value={form.operator} onChange={set('operator')} /></div>
        </div>
        <h2 style={{ marginTop: 18 }}>Density inputs <em>entered manually · used in the calculation, not shown on the result page</em></h2>
        <div className="fields">
          <div className="f"><label>Weight in air (g)</label><input type="number" step="0.001" value={form.w_air} onChange={set('w_air')} /></div>
          <div className="f"><label>Weight in water (g)</label><input type="number" step="0.001" value={form.w_water} onChange={set('w_water')} /></div>
          <div className="f"><label>Water temperature (°C)</label><input type="number" step="0.1" value={form.water_temp} onChange={set('water_temp')} /></div>
        </div>
        <div style={{ marginTop: 16 }}><button className="btn p">Next: eddy current scan →</button></div>
      </form>
    </>
  )

  return (
    <>
      <div className="top">
        <div><div className="crumb">New test › Step 2 of 2 · {sample.code}</div><h1>Eddy current scan <span>{sample.sample_type} · declared {sample.declared_karat}</span></h1></div>
        <div className="btns"><button className="btn g" disabled={busy || !sample.spots.length} onClick={analyse}>Analyse &amp; view result →</button></div>
      </div>
      {err && <div className="err">{err}</div>}
      <div className="grid2">
        <div className="col">
          <div className="card">
            <h2>From the device <em>{dev.connected ? 'connected' : 'connect the device in the sidebar'}</em></h2>
            <p className="note" style={{ marginBottom: 12 }}>1. Hold the probe in air and capture the baseline. 2. Place the probe on a spot and capture. Repeat for 3–5 spots (include the clasp / solder joint).</p>
            <div className="btns">
              <button className="btn" disabled={!dev.connected || busy} onClick={captureBaseline}>Capture baseline (air)</button>
              <button className="btn p" disabled={!dev.connected || busy || !baseline} onClick={captureSpot}>Capture spot {sample.spots.length + 1}</button>
            </div>
            {baseline && <p className="note num" style={{ marginTop: 10 }}>Baseline: {baseline.f_hi.toFixed(1)} Hz{baseline.f_lo != null && ` · ${baseline.f_lo.toFixed(1)} Hz`}</p>}
          </div>
          <div className="card">
            <h2>Manual entry <em>if the device is not connected</em></h2>
            <div className="fields">
              <div className="f"><label>Spot label</label><input placeholder={String(sample.spots.length + 1)} value={manual.label} onChange={(e) => setManual({ ...manual, label: e.target.value })} /></div>
              <div className="f"><label>Δf high freq (Hz)</label><input type="number" value={manual.df_hi} onChange={(e) => setManual({ ...manual, df_hi: e.target.value })} /></div>
              <div className="f"><label>Δf low freq (Hz)</label><input type="number" placeholder="optional" value={manual.df_lo} onChange={(e) => setManual({ ...manual, df_lo: e.target.value })} /></div>
              <div className="f" style={{ alignSelf: 'end' }}><button className="btn" disabled={busy} onClick={addManual}>Add spot</button></div>
            </div>
          </div>
        </div>
        <div className="card">
          <h2>Recorded spots <em>{sample.spots.length} spots</em></h2>
          <table className="num">
            <thead><tr><th>Spot</th><th>Δf high</th><th>Δf low</th><th></th></tr></thead>
            <tbody>
              {sample.spots.map((s) => (
                <tr key={s.id}>
                  <td>{s.label}</td><td>{s.df_hi} Hz</td><td>{s.df_lo ?? '—'}{s.df_lo != null && ' Hz'}</td>
                  <td style={{ textAlign: 'right' }}><button className="btn sm" onClick={() => run(async () => { await api.deleteSpot(s.id); await reload() })}>Remove</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </>
  )
}
```
### 7.10 `web/src/pages/Result.jsx` — the result page (no live signal, no density card)

```jsx
import { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { api } from '../api'
import BandBar from '../components/BandBar'

export default function Result() {
  const { id } = useParams()
  const [sample, setSample] = useState(null)
  const [r, setR] = useState(null)
  const [err, setErr] = useState('')

  const load = async () => {
    setErr('')
    const s = await api.sample(id); setSample(s)
    try { setR(await api.result(id)) } catch { setR(await api.analyse(id)) }
  }
  useEffect(() => { load().catch((e) => setErr(e.message)) }, [id])
  const toggle = async (spot) => { await api.toggleSpot(spot.id, !spot.excluded); setR(await api.analyse(id)); setSample(await api.sample(id)) }

  if (err) return <div className="err">{err} <Link to={`/new/${id}`} className="btn sm">Back to scan</Link></div>
  if (!sample || !r) return <p className="note">Loading…</p>
  const pass = r.verdict === 'PASS'
  const usedIacs = sample.spots.map((s, i) => ({ ...s, iacs: r.spot_iacs?.[i] }))

  return (
    <>
      <div className="top">
        <div>
          <div className="crumb">Results › {sample.code}</div>
          <h1>{sample.sample_type} — declared {sample.declared_karat}
            <span>tested {new Date(sample.created_at).toLocaleString()}{sample.operator && ` · Operator: ${sample.operator}`}</span></h1>
        </div>
        <div className="btns">
          <Link className="btn" to={`/new/${id}`}>Re-scan</Link>
          <a className="btn p" href={api.reportUrl(id)}>Download PDF report</a>
          <button className="btn g" disabled title="Website 2 — future expansion">Send to Digital Gold →</button>
        </div>
      </div>

      <div className="kpis num">
        <div className="k"><div className="l">Electrical conductivity</div><div className="v">{r.iacs_hi}<small>%IACS</small></div><div className="s">≈ {r.ms_per_m} MS/m · mean of {sample.spots.filter((s) => !s.excluded).length} spots</div></div>
        <div className="k"><div className="l">Frequency shift Δf (high)</div><div className="v">{r.avg_df_hi}<small>Hz</small></div><div className="s">average over spots</div></div>
        <div className="k"><div className="l">Spot-to-spot variation</div><div className="v">{r.spot_cv}<small>%</small></div><div className="s">{r.homogeneous ? 'homogeneous (< 5 %)' : 'non-homogeneous'}</div></div>
        <div className="k"><div className="l">Plating check</div><div className="v" style={{ color: r.plating_detected ? 'var(--warn)' : 'var(--ok)' }}>{r.iacs_lo == null ? 'N/A' : r.plating_detected ? 'FLAG' : 'OK'}</div><div className="s">{r.iacs_lo == null ? 'needs low-frequency reading' : `difference ${r.plating_diff} %`}</div></div>
      </div>

      <div className="grid2">
        <div className="col">
          <div className="card">
            <h2>Sample details <em>entered before testing</em></h2>
            <div className="info">
              <div><div>Sample type</div><b>{sample.sample_type}</b></div>
              <div><div>Declared karat</div><b>{sample.declared_karat || '—'}</b></div>
              <div><div>Customer / owner</div><b>{sample.customer_ref || '—'}</b></div>
              <div><div>Hallmark seen</div><b>{sample.hallmark || '—'}</b></div>
            </div>
          </div>
          {r.iacs_lo != null && (
            <div className="card">
              <h2>Eddy current readings by test frequency <em>plating check: surface vs depth</em></h2>
              <div className="freq num">
                <div style={{ background: 'var(--accl)' }}><div className="note">High frequency · surface</div><div className="fv">{r.iacs_hi} <small className="note">%IACS</small></div><div className="note">Δf {r.avg_df_hi} Hz avg</div></div>
                <div style={{ background: 'var(--goldl)' }}><div className="note">Low frequency · deeper</div><div className="fv">{r.iacs_lo} <small className="note">%IACS</small></div><div className="note">Δf {r.avg_df_lo} Hz avg</div></div>
              </div>
              <div className={'banner ' + (r.plating_detected ? 'w' : 'ok')}>
                Difference {r.plating_diff} % — {r.plating_detected ? 'surface and depth differ → possible plating' : 'surface and depth match → solid alloy, no plating'}
              </div>
            </div>
          )}
          <div className="card">
            <h2>Conductivity vs reference bands <em>bands come from your calibration samples</em></h2>
            <BandBar bands={r.bands} value={r.iacs_hi} />
            <table className="num" style={{ marginTop: 10 }}>
              <thead><tr><th>Reference band</th><th>Range (%IACS)</th><th>Match</th></tr></thead>
              <tbody>{r.bands.map((b) => (
                <tr key={b.name} className={b.name === r.band ? 'hl' : ''}>
                  <td>{b.name}</td><td>{b.min_iacs} – {b.max_iacs}</td>
                  <td>{b.name === r.band && <span className="pill ok">THIS SAMPLE</span>}</td>
                </tr>))}
              </tbody>
            </table>
          </div>
        </div>

        <div className="col">
          <div className="card verdict">
            <h2>Verdict <span className={'pill ' + (pass ? 'ok' : 'w')}>{pass ? 'PASS · CONSISTENT' : 'FLAG · FURTHER TESTING'}</span></h2>
            <div style={{ display: 'flex', alignItems: 'baseline', gap: 14 }}>
              {r.purity != null && <div className="big num">{r.purity}%</div>}
              <div style={{ fontSize: 20, fontWeight: 700 }}>{r.karat || '—'}</div>
              <div className="note">confidence {r.confidence} %</div>
            </div>
            <div className="chk"><span>Eddy current band match</span><b>{r.band || 'No match'}</b></div>
            <div className="chk"><span>Plating check</span><b style={{ color: r.plating_detected ? 'var(--warn)' : 'var(--ok)' }}>{r.iacs_lo == null ? 'Not available' : r.plating_detected ? 'Possible plating' : 'No plating detected'}</b></div>
            <div className="chk"><span>Spot consistency</span><b style={{ color: r.homogeneous ? 'var(--ok)' : 'var(--warn)' }}>{r.homogeneous ? 'Consistent' : 'Varies (solder / filler?)'}</b></div>
            <div className="chk"><span>Certificate ID</span><b className="mono" style={{ fontSize: 12 }}>{sample.code} · {r.cert_hash.slice(0, 4)}…{r.cert_hash.slice(-4)}</b></div>
            {r.reasons.length > 0 && <div className="banner w">{r.reasons.join(' · ')}</div>}
          </div>
          <div className="card">
            <h2>Scan points <em>click a row's button to exclude it</em></h2>
            <table className="num">
              <thead><tr><th>Spot</th><th>Δf high</th><th>Δf low</th><th>%IACS</th><th></th></tr></thead>
              <tbody>{usedIacs.map((s) => {
                const off = r.band && Math.abs(s.iacs - r.iacs_hi) / r.iacs_hi > 0.05
                return (
                  <tr key={s.id} style={{ opacity: s.excluded ? 0.45 : 1 }}>
                    <td>{s.label}</td><td>{s.df_hi} Hz</td><td>{s.df_lo ?? '—'}</td><td>{s.iacs}</td>
                    <td style={{ textAlign: 'right' }}>
                      {!s.excluded && <span className={'pill ' + (off ? 'w' : 'ok')}>{off ? 'Check' : 'OK'}</span>}{' '}
                      <button className="btn sm" onClick={() => toggle(s)}>{s.excluded ? 'Include' : 'Exclude'}</button>
                    </td>
                  </tr>)
              })}</tbody>
            </table>
          </div>
        </div>
      </div>
    </>
  )
}
```
### 7.11 `web/src/pages/History.jsx`

```jsx
import { useEffect, useState } from 'react'
import { api } from '../api'
import { SampleTable } from './Dashboard'

export default function History() {
  const [samples, setSamples] = useState([])
  const [q, setQ] = useState('')
  const load = () => api.samples().then(setSamples)
  useEffect(() => { load() }, [])
  const del = async (id) => { if (confirm('Delete this sample and its readings?')) { await api.deleteSample(id); load() } }
  const shown = samples.filter((s) => (s.code + s.sample_type + (s.customer_ref || '')).toLowerCase().includes(q.toLowerCase()))
  return (
    <>
      <div className="top"><div><div className="crumb">Records</div><h1>Sample history</h1></div></div>
      <div className="card">
        <div className="f" style={{ maxWidth: 320, marginBottom: 10 }}>
          <input placeholder="Search code, type or customer" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <SampleTable samples={shown} onDelete={del} />
      </div>
    </>
  )
}
```
### 7.12 `web/src/pages/Calibration.jsx`

```jsx
import { useEffect, useState } from 'react'
import { api } from '../api'
import { captureAverage, subscribe } from '../serial'

// Calibration: measure reference samples whose conductivity (%IACS) is known.
// The backend fits a straight line  %IACS = m·Δf + c  for each frequency.
export default function Calibration() {
  const [data, setData] = useState({ points: [], fit: null })
  const [f, setF] = useState({ reference_name: '', known_iacs: '', df_hi: '', df_lo: '' })
  const [baseline, setBaseline] = useState(null)
  const [dev, setDev] = useState({ connected: false })
  const [err, setErr] = useState('')
  useEffect(() => subscribe(setDev), [])
  const load = () => api.calibration().then(setData).catch((e) => setErr(e.message))
  useEffect(() => { load() }, [])

  const run = async (fn) => { setErr(''); try { await fn() } catch (e) { setErr(e.message) } }
  const fromDevice = () => run(async () => {
    if (!baseline) throw new Error('Capture the baseline first')
    const r = await captureAverage(10)
    setF({ ...f, df_hi: (r.f_hi - baseline.f_hi).toFixed(1), df_lo: r.f_lo != null && baseline.f_lo != null ? (r.f_lo - baseline.f_lo).toFixed(1) : '' })
  })
  const save = () => run(async () => {
    if (!f.reference_name || f.known_iacs === '' || f.df_hi === '') throw new Error('Fill name, known %IACS and Δf high')
    setData(await api.addCalibration({ reference_name: f.reference_name, known_iacs: Number(f.known_iacs),
      df_hi: Number(f.df_hi), df_lo: f.df_lo === '' ? null : Number(f.df_lo) }))
    setF({ reference_name: '', known_iacs: '', df_hi: '', df_lo: '' })
  })
  const fmt = (c) => c && `%IACS = ${c[0].toFixed(5)} · Δf ${c[1] >= 0 ? '+' : '−'} ${Math.abs(c[1]).toFixed(3)}`

  return (
    <>
      <div className="top"><div><div className="crumb">Setup</div><h1>Calibration</h1></div></div>
      {err && <div className="err">{err}</div>}
      <div className="card">
        <h2>Add a reference sample <em>use samples of known karat / conductivity — at least 2, ideally 4+</em></h2>
        <div className="fields">
          <div className="f"><label>Reference name</label><input placeholder="22K ref coin" value={f.reference_name} onChange={(e) => setF({ ...f, reference_name: e.target.value })} /></div>
          <div className="f"><label>Known conductivity (%IACS)</label><input type="number" value={f.known_iacs} onChange={(e) => setF({ ...f, known_iacs: e.target.value })} /></div>
          <div className="f"><label>Δf high (Hz)</label><input type="number" value={f.df_hi} onChange={(e) => setF({ ...f, df_hi: e.target.value })} /></div>
          <div className="f"><label>Δf low (Hz)</label><input type="number" placeholder="optional" value={f.df_lo} onChange={(e) => setF({ ...f, df_lo: e.target.value })} /></div>
        </div>
        <div className="btns" style={{ marginTop: 12 }}>
          <button className="btn" disabled={!dev.connected} onClick={() => run(async () => setBaseline(await captureAverage(10)))}>Capture baseline (air)</button>
          <button className="btn" disabled={!dev.connected || !baseline} onClick={fromDevice}>Read Δf from device</button>
          <button className="btn p" onClick={save}>Save point</button>
        </div>
      </div>
      <div className="card">
        <h2>Calibration points <em>{data.fit ? 'fit active' : 'need at least 2 points'}</em></h2>
        {data.fit && <p className="note mono" style={{ marginBottom: 8 }}>High: {fmt(data.fit.hi)}<br />{data.fit.lo && <>Low: {fmt(data.fit.lo)}</>}</p>}
        <table className="num">
          <thead><tr><th>Reference</th><th>Known %IACS</th><th>Δf high</th><th>Δf low</th><th></th></tr></thead>
          <tbody>{data.points.map((p) => (
            <tr key={p.id}><td>{p.reference_name}</td><td>{p.known_iacs}</td><td>{p.df_hi}</td><td>{p.df_lo ?? '—'}</td>
              <td style={{ textAlign: 'right' }}><button className="btn sm" onClick={() => run(async () => { await api.deleteCalibration(p.id); load() })}>Delete</button></td></tr>))}
          </tbody>
        </table>
      </div>
    </>
  )
}
```
### 7.13 `web/src/pages/Settings.jsx` — bands and correction equation

```jsx
import { useEffect, useState } from 'react'
import { api } from '../api'

export default function Settings() {
  const [bands, setBands] = useState([])
  const [corr, setCorr] = useState({ corr_a: 1, corr_b: 0 })
  const [nb, setNb] = useState({ name: '', min_iacs: '', max_iacs: '' })
  const [msg, setMsg] = useState('')
  const load = () => { api.bands().then(setBands); api.settings().then(setCorr) }
  useEffect(() => { load() }, [])
  const saveBand = async (b) => { await api.updateBand(b.id, { name: b.name, min_iacs: Number(b.min_iacs), max_iacs: Number(b.max_iacs) }); setMsg('Band saved'); load() }
  const edit = (i, k, v) => setBands(bands.map((b, j) => (j === i ? { ...b, [k]: v } : b)))

  return (
    <>
      <div className="top"><div><div className="crumb">Setup</div><h1>Settings</h1></div></div>
      {msg && <div className="banner ok" style={{ marginTop: 0 }}>{msg}</div>}
      <div className="card">
        <h2>Reference bands <em>%IACS ranges for each karat — set these from your calibration results</em></h2>
        <table>
          <thead><tr><th>Name</th><th>Min %IACS</th><th>Max %IACS</th><th></th></tr></thead>
          <tbody>{bands.map((b, i) => (
            <tr key={b.id}>
              <td className="f"><input value={b.name} onChange={(e) => edit(i, 'name', e.target.value)} /></td>
              <td className="f"><input type="number" value={b.min_iacs} onChange={(e) => edit(i, 'min_iacs', e.target.value)} /></td>
              <td className="f"><input type="number" value={b.max_iacs} onChange={(e) => edit(i, 'max_iacs', e.target.value)} /></td>
              <td><button className="btn sm" onClick={() => saveBand(b)}>Save</button></td>
            </tr>))}
            <tr>
              <td className="f"><input placeholder="New band" value={nb.name} onChange={(e) => setNb({ ...nb, name: e.target.value })} /></td>
              <td className="f"><input type="number" value={nb.min_iacs} onChange={(e) => setNb({ ...nb, min_iacs: e.target.value })} /></td>
              <td className="f"><input type="number" value={nb.max_iacs} onChange={(e) => setNb({ ...nb, max_iacs: e.target.value })} /></td>
              <td><button className="btn sm p" onClick={async () => { await api.addBand({ name: nb.name, min_iacs: Number(nb.min_iacs), max_iacs: Number(nb.max_iacs) }); setNb({ name: '', min_iacs: '', max_iacs: '' }); load() }}>Add</button></td>
            </tr>
          </tbody>
        </table>
      </div>
      <div className="card">
        <h2>Density correction equation <em>purity = a × raw purity + b</em></h2>
        <div className="fields">
          <div className="f"><label>a (slope)</label><input type="number" step="0.001" value={corr.corr_a} onChange={(e) => setCorr({ ...corr, corr_a: e.target.value })} /></div>
          <div className="f"><label>b (offset, %)</label><input type="number" step="0.01" value={corr.corr_b} onChange={(e) => setCorr({ ...corr, corr_b: e.target.value })} /></div>
          <div className="f" style={{ alignSelf: 'end' }}><button className="btn p" onClick={async () => { setCorr(await api.saveSettings({ corr_a: Number(corr.corr_a), corr_b: Number(corr.corr_b) })); setMsg('Correction saved') }}>Save</button></div>
        </div>
      </div>
    </>
  )
}
```
---

## 8. Step 6 — Run the website

Keep the backend running in terminal 1. In terminal 2, inside the `web` folder:

```bash
npm run dev
```

Open **http://localhost:5173** in **Chrome**. You should see the dashboard with the dark sidebar.

**Quick check without hardware:**
1. **Calibration** → add 2–4 points by hand, for example `24K ref, 70, -1800, -1470` and `22K ref, 15.8, -410, -336`.
2. **New test** → fill in the details and density (18.42 / 17.38 / 28) → Next.
3. Under **Manual entry**, add 3–5 spots (e.g. −408 / −334, −419 / −341 …).
4. **Analyse & view result** → you should get **PASS · 22K**. Then download the PDF.

---

## 9. Step 7 — Firmware for the device

The website expects the microcontroller to print one JSON line per reading at **115200 baud**:

```
{"f_hi":101234.5,"f_lo":20311.2,"amp":2.410}
```

- `f_hi`: oscillator frequency (Hz) of the high-frequency coil circuit. **Required.**
- `f_lo`: low-frequency coil circuit. Optional. Without it, the plating check shows "N/A".
- `amp`: optional amplitude.

If your circuit already outputs a steady square wave from an LC oscillator, this sketch counts it. Feed the oscillator output through a comparator or Schmitt trigger (e.g. 74HC14) so the pin sees a clean 0–5 V signal.

Save as `firmware/aurumndt.ino` and upload with the Arduino IDE:

```cpp
// AurumNDT firmware — Arduino Uno / Nano (adapt pins for ESP32)
// Counts pulses from the eddy current oscillator output(s) and prints one JSON line per reading.
// Pin 2 = high-frequency coil oscillator output (through a comparator / Schmitt trigger, 0–5 V square wave)
// Pin 3 = low-frequency coil oscillator output (optional — set HAS_LOW_FREQ false if you only have one coil)
// A0    = amplitude (optional, e.g. rectified + filtered coil voltage)

const unsigned long GATE_MS = 100;        // counting window -> 10 readings per second
volatile unsigned long countHi = 0, countLo = 0;
const bool HAS_LOW_FREQ = true;

void isrHi() { countHi++; }
void isrLo() { countLo++; }

void setup() {
  Serial.begin(115200);
  pinMode(2, INPUT); pinMode(3, INPUT);
  attachInterrupt(digitalPinToInterrupt(2), isrHi, RISING);
  if (HAS_LOW_FREQ) attachInterrupt(digitalPinToInterrupt(3), isrLo, RISING);
}

void loop() {
  noInterrupts(); countHi = 0; countLo = 0; interrupts();
  delay(GATE_MS);
  noInterrupts(); unsigned long h = countHi, l = countLo; interrupts();

  float fHi = h * (1000.0 / GATE_MS);     // Hz
  float fLo = l * (1000.0 / GATE_MS);
  float amp = analogRead(A0) * (5.0 / 1023.0);

  Serial.print("{\"f_hi\":"); Serial.print(fHi, 1);
  if (HAS_LOW_FREQ) { Serial.print(",\"f_lo\":"); Serial.print(fLo, 1); }
  Serial.print(",\"amp\":"); Serial.print(amp, 3);
  Serial.println("}");
}
```
> **This sketch has not been tested on your hardware.** If your circuit reports voltage instead of frequency (for example an amplitude-based detector on an ADC pin), keep the JSON keys the same and put the voltage reading in `f_hi`. The rest of the software works unchanged, because calibration maps whatever number you send to %IACS.
>
> Open **Tools → Serial Monitor** at 115200 to check the lines before you connect from the website. **Close the Serial Monitor before you connect from Chrome**, because only one program can use the port at a time.

---

## 10. Step 8 — Calibrate (do this before real tests)

Calibration turns "Hz shift" into "%IACS". Without it the numbers mean nothing.

1. **Get reference pieces whose conductivity is known.** The common approach is standard metal pieces: copper, aluminium and brass blocks. Check the %IACS value for the exact alloy you have, from its datasheet or with a conductivity meter. Also measure your **known-karat gold samples** (24K coin or bar, 22K hallmarked piece, 18K piece) and a **gold-plated** piece.
2. In **Calibration**, connect the device → **Capture baseline (air)** → place the probe on the reference → **Read Δf from device** → enter the known %IACS → **Save point**. Repeat for every reference. Use at least 2 points, ideally 4 or more.
3. Measure each known-karat gold sample as a normal test and note the %IACS it gets.
4. In **Settings → Reference bands**, set the min/max %IACS for 24K, 22K, 18K and gold-plated from those measurements. Use the measured value ± about 2.5 %IACS as a starting range.
5. In **Settings → Density correction**, enter your correction equation's a and b. Start with a = 1 and b = 0. Then compare the app's density purity against your known samples and fit a straight line.

**Keep the probe distance (lift-off), temperature and coil the same for every test.** Eddy current readings are very sensitive to lift-off.

> The default bands that ship with the app (24K 65–72, 22K 12.5–17.5, 18K 8–12.4, plated brass 26–32 %IACS) are **placeholders**. Replace them with your own calibration results.

---

## 11. How the result is decided

| Check | Rule | Shown as |
|---|---|---|
| Conductivity | Mean %IACS of the included spots (high frequency) | top tile + band scale |
| Band match | Which reference band contains the mean %IACS | "22K band" |
| Plating | Difference between high f and low f %IACS > 8 % | "Possible plating" |
| Homogeneity | Spot CV > 5 % | "Varies (solder / filler?)" |
| Density purity | Mixing model + correction → karat | big purity % in the verdict |
| Agreement | Density karat must equal the eddy current band | reason in the verdict |
| Verdict | No problems → **PASS**, otherwise **FLAG · further testing** | verdict pill |

You can change the thresholds at the top of `analysis.py` (`PLATING_THRESHOLD`, `HOMOGENEITY_LIMIT`, `RHO_BASE`).

**Why 2 frequencies catch plating:** eddy currents penetrate less at high frequency (skin depth δ = 1/√(π·f·μ·σ)). The high frequency therefore "sees" mostly the gold surface, while the low frequency reaches the base metal. Solid gold reads the same at both. Plated brass does not.

---

## 12. Troubleshooting

| Problem | Fix |
|---|---|
| "Backend not reachable" on the dashboard | Is `uvicorn` running on port 8000? Check terminal 1. |
| "Add at least 2 calibration points first" | Go to Calibration and add points. |
| "Connect device" button missing | Use Chrome or Edge. Firefox and Safari don't support Web Serial. |
| "No readings from the device" | Close the Arduino Serial Monitor, check the baud rate (115200), check that the sketch prints JSON. |
| Δf jumps around | Hold the probe steady, use a fixed holder/jig, and increase `GATE_MS` to 200. |
| PDF doesn't download | Run Analyse first. The PDF needs a saved result. |
| Want to start fresh | Stop the backend, delete `backend/aurumndt.db`, start it again. |

---

## 13. Build order checklist

- [ ] Step 1: Python environment and requirements installed
- [ ] Step 2: all backend files created
- [ ] Step 3: `/docs` opens, `pytest` shows 3 passed
- [ ] Step 4–5: React app created, all frontend files added
- [ ] Step 6: manual-entry test gives PASS · 22K and a PDF
- [ ] Step 7: firmware prints JSON lines in the Serial Monitor
- [ ] Step 8: calibrated with real reference samples, bands updated
- [ ] Tested at least: one 22K piece, one 18K piece, one plated piece (should be FLAG)
- [ ] Screenshots of Dashboard, New test, Result and PDF for the review deck

---

# Part B — Website 2: Digital Gold Platform (future expansion)

Build this **after** Website 1 works. It reuses the same backend, so you only add new tables, endpoints and pages. For the project, keep it a **demo**: simulated gold rate, simulated KYC, simulated vault. Running it for real needs a licensed vault/refiner partner, and SEBI has said that digital gold sits outside its regulation.

### B.1 How it works

1. **Customer KYC:** name, phone, PAN (demo: just store them, with a "verified" checkbox).
2. **Device test:** the buyer opens a Website 1 result with verdict **PASS** → "Send to Digital Gold". A FLAG result cannot be converted.
3. **Valuation:** `fine gold (g) = weight × purity`, then subtract the melting/refining loss (e.g. 0.5 %) and the service charge (e.g. 1 %). `value = credited grams × live 24K rate`. The rate is locked for 5 minutes.
4. **Consent:** the customer confirms with an OTP (demo: show the OTP on screen). The jewellery is sealed and a seal number is recorded.
5. **Melt & vault:** the admin marks the lot "received by refiner". The refiner's purity is entered, and **if it differs from the device, the refiner's value is final** (the difference is adjusted).
6. **Credit:** the grams are added to the customer's wallet as a ledger entry. The customer can then sell (grams × rate − spread), redeem as a coin, or transfer.

### B.2 New tables

| Table | Main columns |
|---|---|
| `customers` | id, name, phone, pan, kyc_verified, created_at |
| `wallets` | id, customer_id, balance_mg (store **milligrams as an integer**, never float) |
| `conversions` | id, sample_id, customer_id, gross_g, purity, fine_mg, loss_mg, fee_mg, credit_mg, rate_per_g, status (QUOTED → CONSENTED → SEALED → AT_REFINER → CREDITED / REJECTED), seal_no, refiner_purity, created_at |
| `ledger` | id, wallet_id, type (CREDIT_EXCHANGE, BUY, SELL, REDEEM, TRANSFER_IN/OUT, ADJUST), mg (+/−), rate_per_g, ref, created_at |
| `rates` | id, rate_24k_per_g, source ("manual demo"), created_at |
| `vault_lots` | id, conversion_ids, total_mg, refiner, status |

**Rule:** the wallet balance must always equal the sum of its ledger rows. Write each balance change and its ledger row in **one database transaction**.

### B.3 New endpoints

`POST /api/customers` · `GET /api/customers/{id}` · `POST /api/conversions` (from sample_id + customer_id → quote) · `POST /api/conversions/{id}/otp` · `POST /api/conversions/{id}/consent` · `POST /api/conversions/{id}/seal` · `POST /api/conversions/{id}/refiner` · `POST /api/conversions/{id}/credit` · `GET /api/wallets/{id}` · `GET /api/wallets/{id}/ledger` · `POST /api/wallets/{id}/sell` · `POST /api/wallets/{id}/redeem` · `GET/POST /api/rates` · `GET /api/vault/reconciliation` (total vault gold vs total of all wallets)

### B.4 Pages (dark theme from the `app2-digital.png` mockup)

- **Buyer portal:** Dashboard (today's conversions, grams received/credited, flagged) · Convert jewellery (5-step stepper: KYC → Device test → Valuation & consent → Melt & vault → Credit) · Customers · Vault lots · Payouts
- **Customer app (mobile-width):** wallet balance in grams and ₹ · Buy / Sell / Redeem / Transfer · activity list · vault info
- **Admin:** set the demo rate, mark refiner results, reconciliation report

### B.5 Suggested build order

1. Tables + rate endpoint → 2. Customers + wallets → 3. Conversion quote from a PASS sample → 4. OTP consent → 5. Credit + ledger → 6. Customer wallet page → 7. Sell / redeem → 8. Reconciliation.

---

*Mockups: `docs/app1-eddy.png` (Website 1), `docs/app2-digital.png` (Website 2), `docs/framework.png` (architecture).*
