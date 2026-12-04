// Small, crisp SVG visuals shared by the dashboard and the reports (no chart library needed).

/** Progress ring. `value` 0–100. */
export function Ring({ value, size = 56, stroke = 6, color = 'var(--brand)', track = 'var(--surface-sunk)', label, sub, className = '' }) {
  const v = Math.max(0, Math.min(100, Number(value) || 0));
  const r = (size - stroke) / 2; const c = 2 * Math.PI * r;
  return (
    <span className={`vz-ring ${className}`} style={{ width: size, height: size }} role="img" aria-label={`${label ?? ''} ${Math.round(v)}%`.trim()}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={track} strokeWidth={stroke} />
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={color} strokeWidth={stroke} strokeLinecap="round"
          strokeDasharray={`${(v / 100) * c} ${c}`} transform={`rotate(-90 ${size / 2} ${size / 2})`} />
      </svg>
      <span className="vz-ring-in"><b>{label ?? `${Math.round(v)}%`}</b>{sub && <small>{sub}</small>}</span>
    </span>
  );
}

/** Sparkline (area + line). */
export function Spark({ data = [], width = 120, height = 34, color = 'var(--brand)', fill = true, className = '' }) {
  const n = data.length;
  if (n < 2) return <svg className={className} width={width} height={height} />;
  const max = Math.max(...data, 1); const min = Math.min(...data, 0);
  const x = (i) => (i / (n - 1)) * (width - 4) + 2;
  const y = (v) => height - 3 - ((v - min) / (max - min || 1)) * (height - 8);
  const pts = data.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
  const id = `sp${Math.abs(hash(pts))}`;
  return (
    <svg className={`vz-spark ${className}`} width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden="true">
      <defs><linearGradient id={id} x1="0" x2="0" y1="0" y2="1"><stop offset="0" stopColor={color} stopOpacity="0.22" /><stop offset="1" stopColor={color} stopOpacity="0" /></linearGradient></defs>
      {fill && <polygon points={`${x(0)},${height} ${pts} ${x(n - 1)},${height}`} fill={`url(#${id})`} />}
      <polyline points={pts} fill="none" stroke={color} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
      <circle cx={x(n - 1)} cy={y(data[n - 1])} r="2.6" fill={color} />
    </svg>
  );
}

/** Horizontal segmented bar. parts: [{ value, color, label }] */
export function StackBar({ parts, height = 8, className = '' }) {
  const total = parts.reduce((s, p) => s + (p.value || 0), 0) || 1;
  return (
    <div className={`vz-stack ${className}`} style={{ height }} role="img" aria-label={parts.map((p) => `${p.label}: ${p.value}`).join(', ')}>
      {parts.filter((p) => p.value > 0).map((p) => <span key={p.label} title={`${p.label}: ${p.value}`} style={{ width: `${(p.value / total) * 100}%`, background: p.color }} />)}
    </div>
  );
}

/** Thin progress meter with an optional marker (e.g. "where you should be"). */
export function Meter({ value, color = 'var(--brand)', marker, height = 6, className = '' }) {
  const v = Math.max(0, Math.min(100, Number(value) || 0));
  return (
    <div className={`vz-meter ${className}`} style={{ height }}>
      <span style={{ width: `${v}%`, background: color }} />
      {marker != null && <i style={{ left: `${Math.max(0, Math.min(100, marker))}%` }} />}
    </div>
  );
}

/** Legend dot + label + value row. */
export const LegendRow = ({ color, label, value, sub }) => (
  <div className="vz-leg"><i style={{ background: color }} /><span>{label}</span><b>{value}</b>{sub != null && <small>{sub}</small>}</div>
);

function hash(s) { let h = 0; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0; return h; }

export const TONE = { ok: 'var(--green)', warn: 'var(--amber)', bad: 'var(--red)', brand: 'var(--brand)', muted: 'var(--faint)', violet: 'var(--violet)', cyan: 'var(--cyan)', teal: 'var(--teal)' };
export const healthTone = (h) => ({ GREEN: TONE.ok, AMBER: TONE.warn, RED: TONE.bad }[h] || TONE.muted);
