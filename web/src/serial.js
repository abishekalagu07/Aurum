// Web Serial connection to the microcontroller (Chrome / Edge only).
// The firmware must print one JSON object per line, e.g.
//   {"f_hi":101234.5,"f_lo":20311.2,"amp":2.41}
// f_hi / f_lo = oscillator frequency (Hz) at the high / low test frequency.
// f_lo is optional (single-frequency hardware just omits it).

const state = { connected: false, port: null, last: null, error: null }
const listeners = new Set()
const notify = () => listeners.forEach((fn) => fn({ ...state }))

export const serialSupported = () => 'serial' in navigator
export const subscribe = (fn) => { listeners.add(fn); fn({ ...state }); return () => listeners.delete(fn) }
export const getState = () => ({ ...state })

let reader = null
let buffer = []      // recent readings, used by captureAverage()

export async function connect(baudRate = 115200) {
  state.error = null
  try {
    const port = await navigator.serial.requestPort()
    await port.open({ baudRate })
    state.port = port; state.connected = true; notify()
    readLoop(port)
  } catch (e) {
    state.error = e.message; notify()
  }
}

export async function disconnect() {
  try { await reader?.cancel() } catch { /* ignore */ }
  try { await state.port?.close() } catch { /* ignore */ }
  state.connected = false; state.port = null; notify()
}

async function readLoop(port) {
  const decoder = new TextDecoderStream()
  port.readable.pipeTo(decoder.writable).catch(() => {})
  reader = decoder.readable.getReader()
  let partial = ''
  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      partial += value
      const lines = partial.split('\n')
      partial = lines.pop()
      for (const line of lines) {
        try {
          const r = JSON.parse(line.trim())
          if (typeof r.f_hi === 'number') {
            state.last = r
            buffer.push(r); if (buffer.length > 200) buffer.shift()
            notify()
          }
        } catch { /* ignore non-JSON lines (debug prints) */ }
      }
    }
  } catch (e) {
    state.error = e.message
  }
  state.connected = false; notify()
}

// Wait for `n` fresh readings and return their average.
export function captureAverage(n = 10, timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    const start = buffer.length
    const t0 = Date.now()
    const timer = setInterval(() => {
      const fresh = buffer.slice(start)
      if (fresh.length >= n) {
        clearInterval(timer)
        const avg = (k) => {
          const v = fresh.map((r) => r[k]).filter((x) => typeof x === 'number')
          return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null
        }
        resolve({ f_hi: avg('f_hi'), f_lo: avg('f_lo'), amp: avg('amp') })
      } else if (Date.now() - t0 > timeoutMs) {
        clearInterval(timer); reject(new Error('No readings from the device — check the cable and baud rate'))
      }
    }, 100)
  })
}
