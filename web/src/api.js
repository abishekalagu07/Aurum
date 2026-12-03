// In-browser "backend": same interface as the old FastAPI client, data kept in localStorage.
// Port of backend/app/{main,analysis}.py so the app can run on static hosting (GitHub Pages).
// ponytail: localStorage = one browser, ~5 MB; move back to a server DB if data must be shared.

const KEY = 'aurumndt-db'
const DEFAULT_BANDS = [['24K', 65, 72], ['22K', 12.5, 17.5], ['18K', 8, 12.4], ['Gold-plated brass', 26, 32]]

function load() {
  const raw = localStorage.getItem(KEY)
  if (raw) return JSON.parse(raw)
  const db = { seq: 0, samples: [], calibration: [], bands: [], settings: { corr_a: 1, corr_b: 0 } }
  for (const [name, min_iacs, max_iacs] of DEFAULT_BANDS) db.bands.push({ id: ++db.seq, name, min_iacs, max_iacs })
  return db
}
// Every call: load, mutate, save. Returns a deep copy so the UI can't mutate stored data.
async function tx(fn) {
  const db = load()
  const out = await fn(db)
  localStorage.setItem(KEY, JSON.stringify(db))
  return out === undefined ? undefined : structuredClone(out)
}
const fail = (msg) => { throw new Error(msg) }
const now = () => new Date().toISOString()
const round = (x, n) => Math.round(x * 10 ** n) / 10 ** n
const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length
const pstdev = (a) => { const m = mean(a); return Math.sqrt(mean(a.map((x) => (x - m) ** 2))) }

// ---------- analysis (port of analysis.py) ----------
const RHO_AU = 19.32, RHO_BASE = 9.70, PLATING_THRESHOLD = 8.0, HOMOGENEITY_LIMIT = 5.0
const KARAT_TABLE = [[95.8, '24K'], [87.5, '22K'], [79.2, '20K'], [68.8, '18K'], [50.0, '14K']]

const waterDensity = (t) => 1 - ((t + 288.9414) / (508929.2 * (t + 68.12963))) * (t - 3.9863) ** 2
function sampleDensity(w_air, w_water, temp_c) {
  if (w_air <= w_water) fail('Weight in air must be greater than weight in water')
  return w_air / (w_air - w_water) * waterDensity(temp_c)
}
function densityPurity(rho, a = 1, b = 0) {
  const x = (1 / rho - 1 / RHO_BASE) / (1 / RHO_AU - 1 / RHO_BASE)
  return Math.min(100, Math.max(0, a * x * 100 + b))
}
const karatOf = (p) => (KARAT_TABLE.find(([lim]) => p >= lim) || [0, 'Below 14K'])[1]

// Least-squares line through [(delta_f, iacs)] -> [slope, intercept] (np.polyfit degree 1)
export function fitCalibration(points) {
  if (points.length < 2) fail('Need at least 2 calibration points')
  const mx = mean(points.map((p) => p[0])), my = mean(points.map((p) => p[1]))
  const sxx = points.reduce((s, [x]) => s + (x - mx) ** 2, 0)
  if (!sxx) fail('Calibration points need different Δf values')
  const slope = points.reduce((s, [x, y]) => s + (x - mx) * (y - my), 0) / sxx
  return [slope, my - slope * mx]
}
const toIacs = (df, [m, c]) => m * df + c
const matchBand = (iacs, bands) => bands.find((b) => b.min_iacs <= iacs && iacs <= b.max_iacs)?.name ?? null

export function analyse(spots, hiC, loC, bands, density, [ca, cb] = [1, 0]) {
  const used = spots.filter((s) => !s.excluded)
  if (!used.length) fail('No spots to analyse')
  const hi = used.map((s) => toIacs(s.df_hi, hiC))
  const iacs_hi = mean(hi)
  const cv = iacs_hi ? pstdev(hi) / iacs_hi * 100 : 0

  let iacs_lo = null, plating_diff = null, plating = false
  if (loC && used.every((s) => s.df_lo != null)) {
    iacs_lo = mean(used.map((s) => toIacs(s.df_lo, loC)))
    plating_diff = Math.abs(iacs_hi - iacs_lo) / ((iacs_hi + iacs_lo) / 2) * 100
    plating = plating_diff > PLATING_THRESHOLD
  }
  const band = matchBand(iacs_hi, bands)
  const res = {
    iacs_hi: round(iacs_hi, 2), iacs_lo: iacs_lo == null ? null : round(iacs_lo, 2),
    ms_per_m: round(iacs_hi * 0.58, 2), spot_cv: round(cv, 2), homogeneous: cv < HOMOGENEITY_LIMIT,
    plating_diff: plating_diff == null ? null : round(plating_diff, 2), plating_detected: plating, band,
  }
  let purity = null, karat = null
  if (density) {
    const rho = sampleDensity(density.w_air, density.w_water, density.temp_c)
    purity = densityPurity(rho, ca, cb)
    karat = karatOf(purity)
    res.density = round(rho, 3)
  }
  const reasons = []
  if (plating) reasons.push('Possible plating: surface and depth readings differ')
  if (!res.homogeneous) reasons.push('Readings vary between spots (solder / filler?)')
  if (band == null) reasons.push('Conductivity outside every reference band')
  if (karat && band && band.split(/\s+/)[0] !== karat && !band.toLowerCase().includes('plated'))
    reasons.push(`Density says ${karat} but eddy current says ${band}`)
  if (band && band.toLowerCase().includes('plated')) reasons.push('Conductivity matches plated reference')
  return Object.assign(res, {
    purity: purity == null ? null : round(purity, 1), karat: karat || band,
    verdict: reasons.length ? 'FLAG' : 'PASS', reasons,
    confidence: Math.max(40, 95 - 15 * reasons.length - (density ? 0 : 10)),
  })
}

async function sha256(obj) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(obj)))
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

// ---------- helpers ----------
const getSample = (db, id) => db.samples.find((s) => s.id === Number(id)) || fail('Sample not found')
const findSpot = (db, sid) => {
  for (const s of db.samples) { const sp = s.spots.find((p) => p.id === Number(sid)); if (sp) return [s, sp] }
  fail('Spot not found')
}
const sampleOut = ({ result: _r, ...s }) => s
function currentCalibration(db) {
  const pts = db.calibration
  if (pts.length < 2) fail('Add at least 2 calibration points first (Calibration page)')
  const hi = fitCalibration(pts.map((p) => [p.df_hi, p.known_iacs]))
  const lo_pts = pts.filter((p) => p.df_lo != null).map((p) => [p.df_lo, p.known_iacs])
  return [hi, lo_pts.length >= 2 ? fitCalibration(lo_pts) : null]
}
const calibrationOut = (db) => ({
  points: db.calibration.map(({ id, reference_name, known_iacs, df_hi, df_lo }) => ({ id, reference_name, known_iacs, df_hi, df_lo })),
  fit: db.calibration.length >= 2 ? (([hi, lo]) => ({ hi, lo }))(currentCalibration(db)) : null,
})
const resultOut = (s) => ({ sample_id: s.id, code: s.code, cert_hash: s.result.cert_hash, ...s.result.data })
const esc = (v) => String(v ?? '—').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)

// ---------- API ----------
export const api = {
  stats: () => tx((db) => {
    const rs = db.samples.map((s) => s.result).filter(Boolean)
    const today = new Date().toDateString()
    return {
      total_tests: rs.length, today: rs.filter((r) => new Date(r.created_at).toDateString() === today).length,
      passed: rs.filter((r) => r.verdict === 'PASS').length, flagged: rs.filter((r) => r.verdict === 'FLAG').length,
      plating_flags: rs.filter((r) => r.data.plating_detected).length,
    }
  }),
  samples: () => tx((db) => [...db.samples].reverse().map(sampleOut)),
  sample: (id) => tx((db) => sampleOut(getSample(db, id))),
  createSample: (b) => tx((db) => {
    if (!b.sample_type) fail('Sample type is required')
    if ((b.w_air != null && b.w_air <= 0) || (b.w_water != null && b.w_water <= 0)) fail('Weights must be greater than 0')
    const id = ++db.seq
    const s = {
      id, code: `GT-${new Date().getFullYear()}-${String(db.codeSeq = (db.codeSeq || 0) + 1).padStart(4, '0')}`, sample_type: b.sample_type,
      declared_karat: b.declared_karat ?? null, customer_ref: b.customer_ref ?? null, hallmark: b.hallmark ?? null,
      operator: b.operator ?? null, w_air: b.w_air ?? null, w_water: b.w_water ?? null, water_temp: b.water_temp ?? 27,
      created_at: now(), spots: [], result: null,
    }
    db.samples.push(s)
    return sampleOut(s)
  }),
  deleteSample: (id) => tx((db) => { getSample(db, id); db.samples = db.samples.filter((s) => s.id !== Number(id)); return { ok: true } }),
  addSpot: (id, b) => tx((db) => {
    const sp = { id: ++db.seq, label: String(b.label), df_hi: Number(b.df_hi), df_lo: b.df_lo ?? null, amplitude: b.amplitude ?? null, excluded: !!b.excluded }
    if (!Number.isFinite(sp.df_hi)) fail('Δf high must be a number')
    getSample(db, id).spots.push(sp)
    return sp
  }),
  deleteSpot: (sid) => tx((db) => { const [s, sp] = findSpot(db, sid); s.spots = s.spots.filter((p) => p !== sp); return { ok: true } }),
  toggleSpot: (sid, excluded) => tx((db) => { const [, sp] = findSpot(db, sid); sp.excluded = !!excluded; return sp }),
  analyse: (id) => tx(async (db) => {
    const s = getSample(db, id)
    if (!s.spots.length) fail('Record at least one scan spot')
    const [hi, lo] = currentCalibration(db)
    const bands = db.bands.map(({ name, min_iacs, max_iacs }) => ({ name, min_iacs, max_iacs }))
    const density = s.w_air && s.w_water ? { w_air: s.w_air, w_water: s.w_water, temp_c: s.water_temp || 27 } : null
    const spots = s.spots.map((p) => ({ df_hi: p.df_hi, df_lo: p.df_lo, excluded: p.excluded }))
    const data = analyse(spots, hi, lo, bands, density, [db.settings.corr_a, db.settings.corr_b])
    data.spot_iacs = s.spots.map((p) => round(toIacs(p.df_hi, hi), 2))
    data.bands = bands
    data.avg_df_hi = round(mean(spots.map((p) => p.df_hi)), 1)
    const loVals = spots.map((p) => p.df_lo).filter((v) => v != null)
    data.avg_df_lo = loVals.length ? round(mean(loVals), 1) : null
    const cert_hash = await sha256({ code: s.code, spots, data })
    s.result = { data, verdict: data.verdict, cert_hash, created_at: s.result?.created_at || now() }
    return resultOut(s)
  }),
  result: (id) => tx((db) => { const s = getSample(db, id); if (!s.result) fail('Not analysed yet'); return resultOut(s) }),
  calibration: () => tx(calibrationOut),
  addCalibration: (b) => tx((db) => {
    db.calibration.push({ id: ++db.seq, reference_name: b.reference_name, known_iacs: Number(b.known_iacs), df_hi: Number(b.df_hi), df_lo: b.df_lo ?? null, created_at: now() })
    return calibrationOut(db)
  }),
  deleteCalibration: (id) => tx((db) => { db.calibration = db.calibration.filter((p) => p.id !== Number(id)); return { ok: true } }),
  bands: () => tx((db) => db.bands),
  addBand: (b) => tx((db) => { db.bands.push({ id: ++db.seq, name: b.name, min_iacs: Number(b.min_iacs), max_iacs: Number(b.max_iacs) }); return { ok: true } }),
  updateBand: (id, b) => tx((db) => {
    const band = db.bands.find((x) => x.id === Number(id)) || fail('Band not found')
    Object.assign(band, { name: b.name, min_iacs: Number(b.min_iacs), max_iacs: Number(b.max_iacs) })
    return { ok: true }
  }),
  settings: () => tx((db) => db.settings),
  saveSettings: (b) => tx((db) => {
    for (const k of ['corr_a', 'corr_b']) if (k in b) db.settings[k] = Number(b[k])
    return db.settings
  }),

  // Certificate: printable page; the browser's "Save as PDF" replaces the server-side ReportLab PDF.
  printReport: async (id) => {
    const s = await tx((db) => getSample(db, id))
    if (!s.result) fail('Not analysed yet')
    const d = s.result.data
    const rows = [
      ['Sample', s.sample_type], ['Declared karat', s.declared_karat], ['Customer', s.customer_ref], ['Operator', s.operator],
      ['Verdict', d.verdict], ['Estimated purity', d.purity != null ? `${d.purity} %` : null], ['Karat', d.karat],
      ['Conductivity (high f)', `${d.iacs_hi} %IACS (${d.ms_per_m} MS/m)`],
      ['Conductivity (low f)', d.iacs_lo != null ? `${d.iacs_lo} %IACS` : null],
      ['Plating check', d.plating_detected ? 'Possible plating' : 'No plating detected'],
      ['Reference band', d.band || 'No match'], ['Confidence', `${d.confidence} %`],
    ]
    const w = window.open('', '_blank')
    if (!w) fail('Allow pop-ups to print the certificate')
    w.document.write(`<!doctype html><meta charset="utf-8"><title>${esc(s.code)}</title>
<style>body{font:14px Helvetica,Arial,sans-serif;color:#121a2b;margin:18mm}table{border-collapse:collapse;margin:8px 0 16px}
td,th{padding:6px 10px;border-bottom:1px solid #ddd;text-align:left}td:first-child{font-weight:bold;width:55mm}
.spots th{background:#b7860c;color:#fff}.spots td{font-weight:normal;border:1px solid #ddd}small{color:#666}</style>
<h1>AurumNDT — Eddy Current Test Certificate</h1>
<p>Certificate ${esc(s.code)} · ${esc(new Date(s.created_at).toLocaleString())}</p>
<table>${rows.map(([k, v]) => `<tr><td>${esc(k)}</td><td>${esc(v)}</td></tr>`).join('')}</table>
<h3>Scan points</h3>
<table class="spots"><tr><th>Spot</th><th>Δf high (Hz)</th><th>Δf low (Hz)</th><th>Used</th></tr>
${s.spots.map((p) => `<tr><td>${esc(p.label)}</td><td>${p.df_hi.toFixed(0)}</td><td>${p.df_lo == null ? '—' : p.df_lo.toFixed(0)}</td><td>${p.excluded ? 'No' : 'Yes'}</td></tr>`).join('')}</table>
${d.reasons.length ? `<p><b>Notes:</b> ${esc(d.reasons.join('; '))}</p>` : ''}
<p><small>Certificate hash: ${esc(s.result.cert_hash)}</small></p>`)
    w.document.close()
    setTimeout(() => w.print(), 300)
  },
}
