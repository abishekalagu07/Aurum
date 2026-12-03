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
