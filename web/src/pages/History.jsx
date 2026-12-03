import { useEffect, useState } from 'react'
import { api } from '../api'
import { SampleTable } from './Dashboard'

export default function History() {
  const [samples, setSamples] = useState([])
  const [q, setQ] = useState('')
  const load = () => api.samples().then(setSamples)
  useEffect(() => { load() }, [])
  const del = async (id) => { if (confirm('Delete this sample and its readings?')) { await api.deleteSample(id); load() } }
  const shown = samples.filter((s) => (s.code + s.sample_type + (s.customer_ref || '')).toLowerCase().includes(q.toLowerCase()))
  return (
    <>
      <div className="top"><div><div className="crumb">Records</div><h1>Sample history</h1></div></div>
      <div className="card">
        <div className="f" style={{ maxWidth: 320, marginBottom: 10 }}>
          <input placeholder="Search code, type or customer" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <SampleTable samples={shown} onDelete={del} />
      </div>
    </>
  )
}
