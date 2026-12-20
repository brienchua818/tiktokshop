import { useRef, useState } from 'react'
import { inCents, type BreakLine, type PriceBreakdown } from './breakdown'

/** Controls shared by the Singapore and Malaysia profit calculators. */

/** An on/off control: a button with aria-pressed, so it reads as a toggle and the UI audit sees it change. */
export function Switch({ on, label, onToggle }: { on: boolean; label: string; onToggle: () => void }) {
  return (
    <button type="button" aria-pressed={on} onClick={onToggle} className="min-h-11 inline-flex items-center gap-2.5 text-sm text-fg2 text-left">
      <span className={`relative block h-6 w-10 shrink-0 rounded-full transition-colors ${on ? 'bg-accent' : 'bg-chip2 border border-line'}`}>
        <span className={`absolute top-1 left-1 block h-4 w-4 rounded-full bg-fg transition-transform ${on ? 'translate-x-4' : 'translate-x-0'}`} />
      </span>
      <span className="min-w-0">{label}</span>
    </button>
  )
}

const INPUT =
  'w-full min-w-0 h-11 px-3 rounded-lg bg-sunken border border-line text-fg tabular-nums outline-none focus:border-accent placeholder:text-ghost'

/**
 * A cost-card input with a clear (×) button inside it, shown only when the field has a value.
 * Tapping it empties the field and keeps the keyboard there (Brien, 2 Dec 2026). `suffix` leaves
 * room for the unit the Field prints at the right edge.
 */
export function ClearInput({
  value,
  onValue,
  label,
  inputMode,
  placeholder,
  suffix,
  clear = 'always',
  compact,
}: {
  value: string
  onValue: (v: string) => void
  label: string
  inputMode: 'decimal' | 'numeric'
  placeholder?: string
  suffix?: boolean
  /**
   * When the × shows: always (with a value), only while the field is being
   * typed in (narrow fields, so the figure is not hidden behind it), or never.
   */
  clear?: 'always' | 'focus' | 'never'
  /** Tighter padding, centred: for three side-by-side size boxes. */
  compact?: boolean
}) {
  const ref = useRef<HTMLInputElement>(null)
  const [focused, setFocused] = useState(false)
  const filled = value !== '' && (clear === 'always' || (clear === 'focus' && focused))
  const pad = compact ? 'px-1.5 text-center' : ''
  return (
    <span className="relative block">
      <input
        ref={ref}
        value={value}
        inputMode={inputMode}
        placeholder={placeholder}
        aria-label={label}
        onChange={(e) => onValue(e.target.value)}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        className={`${INPUT} ${pad} ${filled ? (suffix ? 'pr-20' : 'pr-11') : suffix ? 'pr-9' : ''}`}
      />
      {filled && (
        <button
          type="button"
          aria-label={`Clear ${label.charAt(0).toLowerCase()}${label.slice(1)}`}
          onPointerDown={(e) => e.preventDefault()}
          onClick={(e) => {
            e.preventDefault()
            onValue('')
            ref.current?.focus()
          }}
          className={`absolute top-0 ${suffix ? 'right-9' : 'right-0'} h-11 w-11 flex items-center justify-center`}
        >
          <span className="h-5 w-5 rounded-full bg-chip2 text-muted text-sm leading-none flex items-center justify-center" aria-hidden="true">
            ×
          </span>
        </button>
      )}
    </span>
  )
}

export function Field({ label, suffix, children }: { label: string; suffix?: string; children: React.ReactNode }) {
  return (
    <label className="block min-w-0">
      <span className="block text-xs text-muted mb-1">{label}</span>
      <span className="relative block">
        {children}
        {suffix && <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-xs text-faint">{suffix}</span>}
      </span>
    </label>
  )
}

export function Segmented({
  label,
  value,
  options,
  onPick,
  cols,
  fit,
  wrap,
}: {
  label: string
  value: string
  options: [string, string][]
  onPick: (v: string) => void
  /** Columns per row; more options than this wrap onto a second row rather than being cut short. */
  cols?: number
  /** Size each choice to its text (at least a thumb wide) so the group can sit beside a field. */
  fit?: boolean
  /** Let a long choice break onto two lines instead of being cut off with "…". */
  wrap?: boolean
}) {
  return (
    <div>
      <span className="block text-xs text-muted mb-1">{label}</span>
      <div
        className="grid gap-1 p-1 rounded-xl bg-sunken border border-line2"
        style={{ gridTemplateColumns: fit ? `repeat(${options.length}, minmax(2.75rem, auto))` : `repeat(${cols ?? options.length}, minmax(0, 1fr))` }}
        role="group"
        aria-label={label}
      >
        {options.map(([v, text]) => (
          <button
            key={v}
            type="button"
            aria-pressed={value === v}
            onClick={() => onPick(v)}
            className={`min-h-9 rounded-lg text-sm ${wrap ? 'px-1 py-1 leading-tight whitespace-normal break-words' : 'truncate'} ${fit ? 'px-1.5' : ''} ${value === v ? 'bg-raised text-fg font-semibold border border-line' : 'text-faint'}`}
          >
            {text}
          </button>
        ))}
      </div>
    </div>
  )
}

/**
 * A two-way switch: one small pill with both choices in it, the picked one lit. Brien, 13 Dec 2026:
 * the Market and Work out rows took two full rows on his phone, so they became two of these side by
 * side on one line. Each half keeps a 44px tap height and its full name for screen readers.
 */
export function Toggle2({
  label,
  value,
  options,
  onPick,
}: {
  label: string
  value: string
  options: [value: string, short: string, full: string][]
  onPick: (v: string) => void
}) {
  return (
    <div role="group" aria-label={label} className="inline-flex shrink-0 p-0.5 rounded-full bg-sunken border border-line2">
      {options.map(([v, short, full]) => (
        <button
          key={v}
          type="button"
          aria-pressed={value === v}
          aria-label={full}
          title={full}
          onClick={() => onPick(v)}
          className={`min-h-11 min-w-12 px-3 rounded-full text-sm whitespace-nowrap ${value === v ? 'bg-raised text-fg font-semibold border border-line' : 'text-faint border border-transparent'}`}
        >
          {short}
        </button>
      ))}
    </div>
  )
}

/**
 * A fold: a group of settings behind one tap, with what it is set to shown on the closed line.
 * Brien, 13 Dec 2026 ("make the calculator nicer and easier to use"): the Malaysia card was one
 * long column of every setting; most are set once, so they fold away with their values in sight.
 */
export function Fold({ title, hint, open, children }: { title: string; hint?: string; open?: boolean; children: React.ReactNode }) {
  return (
    <details className="group rounded-lg border border-line2 bg-sunken/40" open={open}>
      <summary className="min-h-11 px-3 flex items-center gap-2 cursor-pointer list-none [&::-webkit-details-marker]:hidden">
        <span className="text-sm font-semibold text-fg2 shrink-0">{title}</span>
        {hint && <span className="min-w-0 flex-1 truncate text-right text-xs text-faint">{hint}</span>}
        <span aria-hidden="true" className={`text-faint text-xs transition-transform group-open:rotate-180 ${hint ? '' : 'ml-auto'}`}>
          ▾
        </span>
      </summary>
      <div className="space-y-3 px-3 pb-3 pt-1">{children}</div>
    </details>
  )
}

/** The fine print under a calculator: where the rates come from, a tap away instead of a block of text. */
export function HowWorked({ children }: { children: React.ReactNode }) {
  return (
    <details className="order-5 md:col-start-2 group px-1">
      <summary className="min-h-11 flex items-center gap-1.5 cursor-pointer list-none text-xs text-faint [&::-webkit-details-marker]:hidden">
        How this is worked out
        <span aria-hidden="true" className="transition-transform group-open:rotate-180">
          ▾
        </span>
      </summary>
      <p className="text-[11px] leading-relaxed text-faint pb-2">{children}</p>
    </details>
  )
}

const pctText = (v: number) => `${(v * 100).toFixed(1)}%`

/**
 * The net margin as a ring, as on the public Profit Slider (Brien, 2 Dec 2026): the arc is the
 * margin, the notch is the target for this price, the figure sits in the middle.
 */
export function MarginRing({ margin, target, tone }: { margin: number; target: number; tone: 'host' | 'aff' | 'bad' }) {
  const r = 26
  const c = 2 * Math.PI * r
  const f = Math.max(0, Math.min(1, margin))
  const a = 2 * Math.PI * target - Math.PI / 2
  const ink = tone === 'host' ? 'text-host' : tone === 'aff' ? 'text-aff' : 'text-bad'
  return (
    <div className="relative h-14 w-14 sm:h-16 sm:w-16 shrink-0" role="img" aria-label={`Net margin ${pctText(margin)}, target ${pctText(target)}`}>
      <svg viewBox="0 0 64 64" className="h-full w-full" aria-hidden="true">
        <circle cx="32" cy="32" r={r} fill="none" strokeWidth="6" stroke="currentColor" className="text-hair" />
        <circle
          cx="32"
          cy="32"
          r={r}
          fill="none"
          strokeWidth="6"
          strokeLinecap="round"
          stroke="currentColor"
          strokeDasharray={`${f * c} ${c}`}
          transform="rotate(-90 32 32)"
          className={ink}
        />
        <circle cx={32 + r * Math.cos(a)} cy={32 + r * Math.sin(a)} r="2.5" fill="currentColor" className="text-fg" />
      </svg>
      <span className="absolute inset-0 flex flex-col items-center justify-center leading-none">
        <span className="text-xs sm:text-[13px] font-bold tabular-nums text-fg">{pctText(margin)}</span>
        <span className="mt-0.5 text-[9px] font-semibold tracking-wider text-faint">NET</span>
      </span>
    </div>
  )
}

export function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between gap-2 py-1 text-muted">
      <span className="min-w-0 truncate">{label}</span>
      <span className="tabular-nums text-fg">{value}</span>
    </div>
  )
}

const share = (v: number, of: number) => (of ? `${((v / of) * 100).toFixed(1)}%` : '')

function BreakRow({ label, note, value, part, strong, bad }: { label: string; note?: string; value: string; part: string; strong?: boolean; bad?: boolean }) {
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_auto_3.25rem] items-baseline gap-2 py-1.5">
      <span className="min-w-0">
        <span className={`block ${strong ? 'text-fg font-semibold' : 'text-fg2'}`}>{label}</span>
        {note && <span className="block text-[11px] leading-snug text-faint">{note}</span>}
      </span>
      <span className={`tabular-nums text-right ${strong ? 'font-semibold' : ''} ${bad ? 'text-bad' : 'text-fg'}`}>{value}</span>
      <span className="text-right text-xs tabular-nums text-faint">{part}</span>
    </div>
  )
}

/**
 * Every line of one sale, from the selling price down to the net, in cents
 * that add up exactly (Brien, 13 Dec 2026: the breakdown for each calculation,
 * a click away, to analyse different products).
 */
export function BreakdownTable({ b, money }: { b: PriceBreakdown; money: (v: number) => string }) {
  const c = inCents(b)
  const groups: [string, BreakLine[]][] = [
    ['Fees and commission', c.lines.filter((l) => l.kind === 'fee')],
    ['Costs', c.lines.filter((l) => l.kind === 'cost')],
  ]
  return (
    <div className="text-sm">
      <BreakRow label="Selling price" value={money(c.price)} part="100%" strong />
      {groups.map(([title, lines]) => {
        if (!lines.length) return null
        const sum = Math.round(lines.reduce((s, l) => s + l.amount * 100, 0)) / 100
        return (
          <div key={title} className="border-t border-hair pt-1">
            <div className="flex justify-between gap-2 pt-1 text-[11px] font-semibold tracking-wide uppercase text-muted">
              <span>{title}</span>
              <span className="tabular-nums">
                {money(-sum)} · {share(sum, c.price)}
              </span>
            </div>
            {lines.map((l) => (
              <BreakRow key={l.label} label={l.label} note={l.note} value={money(-l.amount)} part={share(l.amount, c.price)} />
            ))}
          </div>
        )
      })}
      <div className="border-t border-line">
        <BreakRow label="Net profit" value={money(c.net)} part={share(c.net, c.price)} strong bad={c.net < 0} />
      </div>
    </div>
  )
}

/** The breakdown behind a tap, closed until opened, with the net on the closed line. */
export function BreakdownDetails({
  b,
  money,
  children,
  label = 'breakdown',
}: {
  b: PriceBreakdown
  money: (v: number) => string
  children?: React.ReactNode
  label?: string
}) {
  const c = inCents(b)
  return (
    <details className="group min-w-0">
      <summary className="min-h-11 flex items-center justify-between gap-2 cursor-pointer list-none [&::-webkit-details-marker]:hidden">
        <span className="text-sm font-semibold text-accent">
          <span className="group-open:hidden">Show {label}</span>
          <span className="hidden group-open:inline">Hide {label}</span>
          <span aria-hidden="true" className="ml-1 inline-block transition-transform group-open:rotate-180">
            ▾
          </span>
        </span>
        <span className={`text-xs tabular-nums ${c.net < 0 ? 'text-bad' : 'text-faint'}`}>
          net profit {money(c.net)} · {share(c.net, c.price)}
        </span>
      </summary>
      <div className="space-y-2 pb-1">
        {children}
        <BreakdownTable b={b} money={money} />
      </div>
    </details>
  )
}
