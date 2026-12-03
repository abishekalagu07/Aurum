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
