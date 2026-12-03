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
