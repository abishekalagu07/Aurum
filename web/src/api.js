// Tiny wrapper around fetch for the FastAPI backend (proxied by Vite at /api)
async function req(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  })
  if (!res.ok) {
    let msg = res.statusText
    try { msg = (await res.json()).detail || msg } catch { /* not JSON */ }
    throw new Error(typeof msg === 'string' ? msg : JSON.stringify(msg))
  }
  return res.json()
}

export const api = {
  stats: () => req('GET', '/api/stats'),
  samples: () => req('GET', '/api/samples'),
  sample: (id) => req('GET', `/api/samples/${id}`),
  createSample: (b) => req('POST', '/api/samples', b),
  deleteSample: (id) => req('DELETE', `/api/samples/${id}`),
  addSpot: (id, b) => req('POST', `/api/samples/${id}/spots`, b),
  deleteSpot: (sid) => req('DELETE', `/api/spots/${sid}`),
  toggleSpot: (sid, excluded) => req('PATCH', `/api/spots/${sid}?excluded=${excluded}`),
  analyse: (id) => req('POST', `/api/samples/${id}/analyse`),
  result: (id) => req('GET', `/api/samples/${id}/result`),
  reportUrl: (id) => `/api/samples/${id}/report.pdf`,
  calibration: () => req('GET', '/api/calibration'),
  addCalibration: (b) => req('POST', '/api/calibration', b),
  deleteCalibration: (id) => req('DELETE', `/api/calibration/${id}`),
  bands: () => req('GET', '/api/bands'),
  addBand: (b) => req('POST', '/api/bands', b),
  updateBand: (id, b) => req('PUT', `/api/bands/${id}`, b),
  settings: () => req('GET', '/api/settings'),
  saveSettings: (b) => req('PUT', '/api/settings', b),
}
