import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { api } from '../api'

export default function Dashboard() {
  const [stats, setStats] = useState(null)
  const [samples, setSamples] = useState([])
  const [err, setErr] = useState('')
  useEffect(() => {
    api.stats().then(setStats).catch((e) => setErr(e.message))
    api.samples().then((s) => setSamples(s.slice(0, 8))).catch(() => {})
  }, [])
  return (
    <>
      <div className="top">
        <div><div className="crumb">Overview</div><h1>Dashboard</h1></div>
        <Link to="/new" className="btn p">+ New test</Link>
      </div>
      {err && <div className="err">Backend not reachable: {err}</div>}
      <div className="kpis num">
        <div className="k"><div className="l">Tests today</div><div className="v">{stats?.today ?? '–'}</div></div>
        <div className="k"><div className="l">Total tests</div><div className="v">{stats?.total_tests ?? '–'}</div></div>
        <div className="k"><div className="l">Passed</div><div className="v" style={{ color: 'var(--ok)' }}>{stats?.passed ?? '–'}</div></div>
        <div className="k"><div className="l">Flagged (incl. plating)</div><div className="v" style={{ color: 'var(--warn)' }}>{stats?.flagged ?? '–'}</div><div className="s">{stats?.plating_flags ?? 0} plating flags</div></div>
      </div>
      <div className="card">
        <h2>Recent samples <Link to="/history" className="note">View all →</Link></h2>
        <SampleTable samples={samples} />
      </div>
    </>
  )
}

export function SampleTable({ samples, onDelete }) {
  if (!samples.length) return <p className="note">No samples yet. Start with “New test”.</p>
  return (
    <table className="num">
      <thead><tr><th>Code</th><th>Type</th><th>Declared</th><th>Customer</th><th>Date</th><th>Spots</th><th></th></tr></thead>
      <tbody>
        {samples.map((s) => (
          <tr key={s.id}>
            <td><b>{s.code}</b></td><td>{s.sample_type}</td><td>{s.declared_karat || '—'}</td>
            <td>{s.customer_ref || '—'}</td><td>{new Date(s.created_at).toLocaleString()}</td><td>{s.spots.length}</td>
            <td style={{ textAlign: 'right' }}>
              <Link className="btn sm" to={`/results/${s.id}`}>Result</Link>{' '}
              <Link className="btn sm" to={`/new/${s.id}`}>Scan</Link>{' '}
              {onDelete && <button className="btn sm" onClick={() => onDelete(s.id)}>Delete</button>}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}
