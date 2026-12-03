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
          <button className="btn p" onClick={() => api.printReport(id).catch((e) => setErr(e.message))}>Download PDF report</button>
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
