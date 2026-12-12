import { useRef } from 'react'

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
}: {
  value: string
  onValue: (v: string) => void
  label: string
  inputMode: 'decimal' | 'numeric'
  placeholder?: string
  suffix?: boolean
}) {
  const ref = useRef<HTMLInputElement>(null)
  const filled = value !== ''
  return (
    <span className="relative block">
      <input
        ref={ref}
        value={value}
        inputMode={inputMode}
        placeholder={placeholder}
        aria-label={label}
        onChange={(e) => onValue(e.target.value)}
        className={`${INPUT} ${filled ? (suffix ? 'pr-20' : 'pr-11') : ''}`}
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
}: {
  label: string
  value: string
  options: [string, string][]
  onPick: (v: string) => void
}) {
  return (
    <div>
      <span className="block text-xs text-muted mb-1">{label}</span>
      <div
        className="grid gap-1 p-1 rounded-xl bg-sunken border border-line2"
        style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` }}
        role="group"
        aria-label={label}
      >
        {options.map(([v, text]) => (
          <button
            key={v}
            type="button"
            aria-pressed={value === v}
            onClick={() => onPick(v)}
            className={`min-h-9 rounded-lg text-sm truncate ${value === v ? 'bg-raised text-fg font-semibold border border-line' : 'text-faint'}`}
          >
            {text}
          </button>
        ))}
      </div>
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
