// Horizontal 0–80 %IACS scale with the reference bands and a marker for this sample
const COLORS = ['#e5c25a', '#ecd38b', '#f6e7bf', '#f9d9c4', '#dfe7f5', '#e7dff5']

export default function BandBar({ bands, value, max = 80 }) {
  const x = (v) => 20 + (Math.min(v, max) / max) * 720
  return (
    <svg viewBox="0 0 760 120" width="100%" style={{ marginTop: 4 }}>
      <rect x="20" y="40" width="720" height="26" rx="5" fill="#f1f3f7" />
      {bands.map((b, i) => (
        <g key={b.name}>
          <rect x={x(b.min_iacs)} y="40" width={x(b.max_iacs) - x(b.min_iacs)} height="26"
            fill={/plated/i.test(b.name) ? '#f9d9c4' : COLORS[i % COLORS.length]} />
          <text x={(x(b.min_iacs) + x(b.max_iacs)) / 2} y={i % 2 ? 32 : 24} fontSize="11" textAnchor="middle"
            fill={/plated/i.test(b.name) ? '#b54708' : '#7a5704'}>{b.name}</text>
        </g>
      ))}
      {value != null && (
        <g>
          <line x1={x(value)} y1="34" x2={x(value)} y2="74" stroke="#121a2b" strokeWidth="2.5" />
          <polygon points={`${x(value) - 6},80 ${x(value) + 6},80 ${x(value)},72`} fill="#121a2b" />
          <text x={x(value)} y="96" fontSize="12" textAnchor="middle" fontWeight="700">{value} this sample</text>
        </g>
      )}
      {[0, 20, 40, 60, 80].map((t) => (
        <text key={t} x={x(t)} y="114" fontSize="10" fill="#8a93a6" textAnchor="middle">{t}</text>
      ))}
    </svg>
  )
}
