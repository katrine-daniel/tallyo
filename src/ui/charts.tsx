import { fmtMoney, type Pence } from '../lib/money';

/** Grouped bar chart (money in vs out) with accessible table fallback. */
export function InOutChart({ data }: { data: { label: string; in: Pence; out: Pence }[] }) {
  const max = Math.max(1, ...data.flatMap((d) => [d.in, d.out]));
  const W = 640, H = 200, pad = 24, bw = (W - pad * 2) / Math.max(1, data.length);
  return (
    <figure>
      <svg viewBox={`0 0 ${W} ${H + 24}`} className="h-auto w-full" role="img" aria-label="Money in and out by month">
        {[0.25, 0.5, 0.75, 1].map((g) => <line key={g} x1={pad} x2={W - pad} y1={H - g * (H - 10)} y2={H - g * (H - 10)} className="stroke-ink-100 dark:stroke-ink-800" />)}
        {data.map((d, i) => {
          const hIn = (d.in / max) * (H - 10);
          const hOut = (d.out / max) * (H - 10);
          const x = pad + i * bw;
          return (
            <g key={d.label}>
              <rect x={x + bw * 0.15} y={H - hIn} width={bw * 0.33} height={hIn} rx={3} className="fill-brand-500"><title>{`${d.label} in ${fmtMoney(d.in)}`}</title></rect>
              <rect x={x + bw * 0.52} y={H - hOut} width={bw * 0.33} height={hOut} rx={3} className="fill-coral-400"><title>{`${d.label} out ${fmtMoney(d.out)}`}</title></rect>
              <text x={x + bw / 2} y={H + 16} textAnchor="middle" className="fill-ink-500 text-[11px]">{d.label}</text>
            </g>
          );
        })}
      </svg>
      <figcaption className="mt-1 flex gap-4 text-xs text-ink-500"><span className="flex items-center gap-1"><span className="h-2.5 w-2.5 rounded-sm bg-brand-500" />Money in</span><span className="flex items-center gap-1"><span className="h-2.5 w-2.5 rounded-sm bg-coral-400" />Money out</span></figcaption>
      <table className="sr-only"><caption>Money in and out</caption><thead><tr><th>Month</th><th>In</th><th>Out</th></tr></thead><tbody>{data.map((d) => <tr key={d.label}><td>{d.label}</td><td>{fmtMoney(d.in)}</td><td>{fmtMoney(d.out)}</td></tr>)}</tbody></table>
    </figure>
  );
}

export function Sparkline({ values, className = 'h-10 w-full' }: { values: number[]; className?: string }) {
  if (values.length < 2) return null;
  const min = Math.min(...values), max = Math.max(...values);
  const span = max - min || 1;
  const pts = values.map((v, i) => `${(i / (values.length - 1)) * 100},${30 - ((v - min) / span) * 28}`).join(' ');
  return <svg viewBox="0 0 100 32" preserveAspectRatio="none" className={className} aria-hidden="true"><polyline points={pts} fill="none" strokeWidth={2} className="stroke-brand-500" vectorEffect="non-scaling-stroke" /></svg>;
}

export function HBar({ value, max, tone = 'brand' }: { value: number; max: number; tone?: 'brand' | 'coral' }) {
  const pct = Math.max(0, Math.min(100, (value / (max || 1)) * 100));
  return <div className="h-2 w-full overflow-hidden rounded-full bg-ink-100 dark:bg-ink-800"><div className={`h-full rounded-full ${tone === 'brand' ? 'bg-brand-500' : 'bg-coral-400'}`} style={{ width: `${pct}%` }} /></div>;
}
