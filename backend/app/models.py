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
