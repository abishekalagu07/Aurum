import { useEffect, useState } from 'react'
import { NavLink, Route, Routes } from 'react-router-dom'
import { subscribe, connect, disconnect, serialSupported } from './serial'
import Dashboard from './pages/Dashboard'
import NewTest from './pages/NewTest'
import Result from './pages/Result'
import History from './pages/History'
import Calibration from './pages/Calibration'
import Settings from './pages/Settings'

function DeviceBox() {
  const [s, setS] = useState({ connected: false })
  useEffect(() => subscribe(setS), [])
  return (
    <div className="dev">
      <span className={'dot' + (s.connected ? ' on' : '')} />
      <b style={{ color: '#fff' }}>{s.connected ? 'Probe connected' : 'Probe not connected'}</b><br />
      {s.last && <>Last f: {s.last.f_hi?.toFixed(0)} Hz{s.last.f_lo != null && ` / ${s.last.f_lo.toFixed(0)} Hz`}<br /></>}
      {s.error && <span style={{ color: '#f8a5a5' }}>{s.error}<br /></span>}
      {serialSupported() ? (
        <button className="btn sm" style={{ marginTop: 8 }} onClick={() => (s.connected ? disconnect() : connect())}>
          {s.connected ? 'Disconnect' : 'Connect device'}
        </button>
      ) : <span>Use Chrome/Edge for USB. Manual entry still works.</span>}
    </div>
  )
}

export default function App() {
  return (
    <div className="shell">
      <aside>
        <div className="logo"><i /><div>AurumNDT<small>Eddy Current Console</small></div></div>
        <nav>
          <NavLink to="/" end>Dashboard</NavLink>
          <NavLink to="/new">New test</NavLink>
          <NavLink to="/history">Sample history</NavLink>
          <NavLink to="/calibration">Calibration</NavLink>
          <NavLink to="/settings">Settings</NavLink>
        </nav>
        <DeviceBox />
      </aside>
      <main>
        <Routes>
          <Route path="/" element={<Dashboard />} />
          <Route path="/new" element={<NewTest />} />
          <Route path="/new/:id" element={<NewTest />} />
          <Route path="/results/:id" element={<Result />} />
          <Route path="/history" element={<History />} />
          <Route path="/calibration" element={<Calibration />} />
          <Route path="/settings" element={<Settings />} />
        </Routes>
      </main>
    </div>
  )
}
