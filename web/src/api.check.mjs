// Run: node web/src/api.check.mjs  — checks the in-browser analysis port (mirrors backend/tests).
import assert from 'node:assert/strict'
import { analyse, fitCalibration } from './api.js'

const C_HI = fitCalibration([[-1800, 70.0], [-410, 15.8], [-300, 11.0], [-720, 29.0]])
const C_LO = fitCalibration([[-1470, 70.0], [-336, 15.8], [-245, 11.0], [-590, 29.0]])
const BANDS = [{ name: '24K', min_iacs: 65, max_iacs: 72 }, { name: '22K', min_iacs: 12.5, max_iacs: 17.5 },
  { name: '18K', min_iacs: 8, max_iacs: 12.4 }, { name: 'Gold-plated brass', min_iacs: 26, max_iacs: 32 }]

const solid = analyse([[-408, -334], [-419, -341], [-410, -336]].map(([df_hi, df_lo]) => ({ df_hi, df_lo })),
  C_HI, C_LO, BANDS, { w_air: 18.42, w_water: 17.38, temp_c: 28 })
assert.equal(solid.verdict, 'PASS'); assert.equal(solid.band, '22K'); assert.equal(solid.karat, '22K')
assert.ok(17.5 < solid.density && solid.density < 17.8)

const plated = analyse(Array(3).fill({ df_hi: -410, df_lo: -590 }), C_HI, C_LO, BANDS, null)
assert.ok(plated.plating_detected); assert.equal(plated.verdict, 'FLAG')

console.log(JSON.stringify({ C_HI, solid: { ...solid, reasons: undefined } }))
console.log('ok')
