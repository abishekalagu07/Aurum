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
