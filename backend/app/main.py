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

# ---------- built web app (production: one service serves API + UI) ----------
import os
from pathlib import Path
from fastapi.responses import FileResponse

WEB_DIST = Path(os.getenv("WEB_DIST", Path(__file__).resolve().parents[2] / "web" / "dist"))

if WEB_DIST.is_dir():
    @app.get("/{path:path}", include_in_schema=False)
    def spa(path: str):
        f = (WEB_DIST / path).resolve()
        if path.startswith("api/"):
            raise HTTPException(404)
        if f.is_file() and f.is_relative_to(WEB_DIST.resolve()):
            return FileResponse(f)
        return FileResponse(WEB_DIST / "index.html")  # react-router handles the route
