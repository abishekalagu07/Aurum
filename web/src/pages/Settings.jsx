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
