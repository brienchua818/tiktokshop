import type { DayPoint } from './dashboard'
import { sgd, sgdShort } from './metrics'

/**
 * Spend against GMV, one pair of bars a day. Hand-drawn SVG, as the Profit
 * tab's ring is: no chart library, colours from the theme tokens through
 * `currentColor`, so day and dark both work. Text is HTML around the drawing,
 * not inside it, so it never stretches with the bars.
 */
export default function SpendChart({ series, unit = 'day' }: { series: DayPoint[]; unit?: 'day' | 'hour' }) {
  const label = unit === 'hour' ? hourLabel : dayLabel
  const peak = Math.max(1, ...series.map((p) => Math.max(p.spend, p.revenue)))
  const top = niceCeil(peak)
  const slot = 10
  // At least six slots wide, the few bars centred: a 40-minute live is one
  // hour's pair of bars, not two bars filling the card.
  const width = Math.max(6 * slot, series.length * slot)
  const pad = (width - series.length * slot) / 2
  const height = 100
  const bar = series.length > 14 ? 3.4 : 3
  const totalSpend = series.reduce((s, p) => s + p.spend, 0)
  const totalGmv = series.reduce((s, p) => s + p.revenue, 0)
  const first = series[0]?.date
  const mid = series[Math.floor((series.length - 1) / 2)]?.date
  const last = series[series.length - 1]?.date

  return (
    <figure className="min-w-0">
      <div className="relative">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          preserveAspectRatio="none"
          className="block w-full h-36"
          role="img"
          aria-label={`Over ${series.length} ${unit === 'hour' ? 'hours' : 'days'}: ad spend ${sgd(totalSpend)}, GMV from GMV Max ${sgd(totalGmv)}.`}
        >
          {[0, 0.5, 1].map((f) => (
            <line
              key={f}
              x1="0"
              x2={width}
              y1={height - f * height + (f === 0 ? -0.5 : f === 1 ? 0.5 : 0)}
              y2={height - f * height + (f === 0 ? -0.5 : f === 1 ? 0.5 : 0)}
              stroke="currentColor"
              strokeWidth="1"
              vectorEffect="non-scaling-stroke"
              className="text-hair"
            />
          ))}
          {series.map((p, i) => {
            const x = pad + i * slot + (slot - bar * 2 - 1) / 2
            const hs = (p.spend / top) * height
            const hr = (p.revenue / top) * height
            return (
              <g key={p.date}>
                <rect x={x} y={height - hs} width={bar} height={hs} rx="0.8" fill="currentColor" className="text-muted" />
                <rect x={x + bar + 1} y={height - hr} width={bar} height={hr} rx="0.8" fill="currentColor" className="text-accent" />
              </g>
            )
          })}
        </svg>
        <span className="absolute left-0 top-0 -translate-y-full pb-0.5 text-[11px] tabular-nums text-faint">{sgdShort(top)}</span>
      </div>
      {pad > 0 ? (
        <figcaption className="mt-1 text-center text-[11px] text-faint tabular-nums truncate">
          {first && last ? (first === last ? label(first) : `${label(first)} – ${label(last)}`) : ''}
        </figcaption>
      ) : (
      <figcaption className="mt-1 grid grid-cols-3 text-[11px] text-faint tabular-nums">
        <span className="truncate">{first ? label(first) : ''}</span>
        <span className="truncate text-center">{series.length > 2 && mid ? label(mid) : ''}</span>
        <span className="truncate text-right">{last ? label(last) : ''}</span>
      </figcaption>
      )}
    </figure>
  )
}

/** The next round number above a value, so the top gridline reads cleanly. */
export function niceCeil(v: number): number {
  if (!(v > 0)) return 1
  const p = 10 ** Math.floor(Math.log10(v))
  for (const m of [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) if (m * p >= v) return m * p
  return 10 * p
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
export function dayLabel(date: string): string {
  const [, m, d] = date.split('-')
  return `${Number(d)} ${MONTHS[Number(m) - 1] ?? ''}`
}

/** "8 pm" for an hour point ("YYYY-MM-DD HH:00"). */
export function hourLabel(point: string): string {
  const h = Number(point.slice(11, 13))
  return `${h % 12 === 0 ? 12 : h % 12} ${h < 12 ? 'am' : 'pm'}`
}
