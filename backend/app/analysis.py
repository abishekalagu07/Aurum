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
