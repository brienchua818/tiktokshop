import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode, type Ref } from 'react'
import { createPortal } from 'react-dom'
import { COST_CURRENCIES, COST_SYMBOL, costCurrencyOf, validateCost, type CostCurrency } from '../lib/tiktok-rules'
import { useDismiss } from '../ui/useDismiss'

const CURRENCY_KEY = 'tikshop:cost-currency'
const SUPPORTED_KEY = 'tikshop:cost-supported'
const OFFERED_KEY = 'tikshop:cost-currencies'

/**
 * The currencies every backend that stores a cost takes. CNY (9 Dec) is
 * offered only once a read says the backend takes it (`cost_currencies`):
 * the app deploys on push and the backend waits for a paste, and a backend
 * from before 9 Dec drops a CNY cost at listing time with only a Log-tab
 * warning (TS-PRD-40) — the same reason the cost box waits for
 * `cost_supported`.
 */
const BASE_CURRENCIES: readonly CostCurrency[] = ['SGD', 'USD']

let offeredMemory: string | null = null
const offeredListeners = new Set<() => void>()
function offeredSnapshot(): string | null {
  try {
    return localStorage.getItem(OFFERED_KEY)
  } catch {
    return offeredMemory
  }
}
function parseOffered(raw: string | null): CostCurrency[] {
  const said = String(raw ?? '').split(',')
  return COST_CURRENCIES.filter((c) => BASE_CURRENCIES.includes(c) || said.includes(c))
}

/** The currencies the picker offers now, from the last read (SGD and USD until one says more). */
export function offeredCostCurrencies(): CostCurrency[] {
  return parseOffered(offeredSnapshot())
}

/** offeredCostCurrencies, re-rendering when a read changes it. */
export function useOfferedCostCurrencies(): CostCurrency[] {
  const raw = useSyncExternalStore(
    (cb) => {
      offeredListeners.add(cb)
      return () => offeredListeners.delete(cb)
    },
    offeredSnapshot,
    offeredSnapshot,
  )
  return useMemo(() => parseOffered(raw), [raw])
}

/**
 * Records what a read said the backend takes. `fromRead` is undefined while
 * no read has come back (the last answer stands); a read without the field is
 * an older backend, so SGD and USD only.
 */
export function useCostCurrenciesFromRead(fromRead: readonly string[] | undefined): void {
  const said = fromRead === undefined ? undefined : parseOffered(fromRead.join(',')).join(',')
  useEffect(() => {
    if (said === undefined || said === offeredSnapshot()) return
    offeredMemory = said
    try {
      localStorage.setItem(OFFERED_KEY, said)
    } catch {
      /* private mode: offeredMemory holds it for this visit */
    }
    offeredListeners.forEach((cb) => cb())
  }, [said])
}

/** `c` if the picker offers it, else SGD: a remembered CNY is not used against a backend that would drop it. */
export function usableCostCurrency(c: CostCurrency, offered: readonly CostCurrency[] = offeredCostCurrencies()): CostCurrency {
  return offered.includes(c) ? c : 'SGD'
}

/**
 * Whether the backend stores a cost, remembered between visits.
 *
 * Said by `listingState`, which needs a TikTok read: on its own the box would
 * be missing until that read came back, and for good when it failed (review,
 * 29 Nov). So the last answer is kept on the phone and used until a read says
 * otherwise. A read that does not say so clears it: the backend is older, or
 * was rolled back, and would drop a cost without a word.
 *
 * `fromRead` is undefined while no read has come back.
 */
export function useCostSupported(fromRead: boolean | undefined): boolean {
  const [remembered, setRemembered] = useState(() => {
    try {
      return localStorage.getItem(SUPPORTED_KEY) === '1'
    } catch {
      return false
    }
  })
  useEffect(() => {
    if (fromRead === undefined) return
    setRemembered(fromRead)
    try {
      if (fromRead) localStorage.setItem(SUPPORTED_KEY, '1')
      else localStorage.removeItem(SUPPORTED_KEY)
    } catch {
      /* private mode: known for this visit only */
    }
  }, [fromRead])
  return fromRead ?? remembered
}

/** The currency this phone last used for a cost (SGD, USD or CNY), SGD if none. */
export function rememberedCostCurrency(): CostCurrency {
  try {
    const saved = localStorage.getItem(CURRENCY_KEY)
    return (COST_CURRENCIES as readonly string[]).includes(saved ?? '') ? (saved as CostCurrency) : 'SGD'
  } catch {
    return 'SGD'
  }
}

/**
 * Whether this phone has ever chosen a cost currency (tapped one, or answered
 * the question below). Until it has, the SGD the picker shows is a default,
 * not a choice: E1-E5 of the (E) India listing were saved as S$5 that way
 * when they were US$5 (Brien, 10 Dec).
 */
let chosenMemory = false
const CHOSEN_KEY = 'tikshop:cost-currency-chosen'
export function costCurrencyChosen(): boolean {
  try {
    return (
      localStorage.getItem(CHOSEN_KEY) === '1' ||
      (COST_CURRENCIES as readonly string[]).includes(localStorage.getItem(CURRENCY_KEY) ?? '')
    )
  } catch {
    return chosenMemory
  }
}

/**
 * A currency tapped where it is not this phone's default to remember (Edit
 * cost keeps the listing forms' currency as it was): still a choice, so the
 * question is not asked.
 */
export function markCostCurrencyChosen(): void {
  try {
    localStorage.setItem(CHOSEN_KEY, '1')
  } catch {
    chosenMemory = true // private mode: for this visit only
  }
}

/** Remember `c` as this phone's cost currency: a choice, so the question is not asked again. */
export function rememberCostCurrency(c: CostCurrency): void {
  try {
    localStorage.setItem(CURRENCY_KEY, c)
  } catch {
    chosenMemory = true // private mode: remembered for this visit only
  }
}

/**
 * The question asked once, before the first cost this phone saves: "Is this
 * cost in SGD, USD or CNY?", three big buttons, the answer remembered. A cost
 * is never saved in a currency nobody chose.
 *
 * `confirm(current)` resolves at once with `current` when the phone has
 * chosen before; otherwise it opens the question and resolves with the
 * answer, or null when it is closed unanswered (then nothing is saved: the
 * operator taps List or Save again). `question` must be rendered.
 */
export function useCurrencyQuestion() {
  const offered = useOfferedCostCurrencies()
  const [open, setOpen] = useState<{ cost: string } | null>(null)
  const resolver = useRef<((c: CostCurrency | null) => void) | null>(null)
  const settle = useCallback((c: CostCurrency | null) => {
    if (c) rememberCostCurrency(c)
    const r = resolver.current
    resolver.current = null
    setOpen(null)
    r?.(c)
  }, [])
  // Closing the screen with the question up is a "not answered".
  useEffect(() => () => resolver.current?.(null), [])
  const confirm = useCallback(
    (current: CostCurrency, cost = ''): Promise<CostCurrency | null> => {
      if (costCurrencyChosen()) return Promise.resolve(current)
      resolver.current?.(null)
      return new Promise((resolve) => {
        resolver.current = resolve
        setOpen({ cost })
      })
    },
    [],
  )
  const question = open ? (
    <CurrencyQuestion cost={open.cost} offered={offered} onPick={(c) => settle(c)} onClose={() => settle(null)} />
  ) : null
  return { confirm, question }
}

/** "Is this cost in SGD, USD or CNY?" over everything, the sheet included. */
function CurrencyQuestion({
  cost,
  offered,
  onPick,
  onClose,
}: {
  cost: string
  offered: readonly CostCurrency[]
  onPick: (c: CostCurrency) => void
  onClose: () => void
}) {
  // useDismiss locks the page behind; Escape is taken here first, in the
  // capture phase, so it closes this question and not the sheet under it too
  // (Edit cost, Bulk Add).
  useDismiss(useCallback(() => {}, []))
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key !== 'Escape') return
      event.stopPropagation()
      onClose()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose])
  const names = offered.length > 1 ? `${offered.slice(0, -1).join(', ')} or ${offered[offered.length - 1]}` : offered[0]
  const body = (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center" data-currency-question>
      <button className="absolute inset-0 bg-scrim" onClick={onClose} aria-label="Close" />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="cost-currency-q"
        className="relative w-full sm:max-w-sm bg-surface border-t sm:border border-line rounded-t-2xl sm:rounded-2xl p-4 pb-[max(1rem,env(safe-area-inset-bottom))]"
      >
        <h2 id="cost-currency-q" className="text-base font-semibold text-fg">
          Is this cost in {names}?
        </h2>
        <p className="text-sm text-muted mt-1">
          {cost.trim() ? (
            <>
              The cost <span className="text-fg font-medium tabular-nums">{cost.trim()}</span> is saved with its currency.{' '}
            </>
          ) : null}
          Asked once on this phone; change it any time with the currency buttons.
        </p>
        <div className="grid gap-2 mt-3" style={{ gridTemplateColumns: `repeat(${offered.length}, minmax(0, 1fr))` }}>
          {offered.map((c) => (
            <button
              key={c}
              type="button"
              onClick={() => onPick(c)}
              className="min-h-16 rounded-xl bg-sunken border border-line hover:border-accent text-fg flex flex-col items-center justify-center"
            >
              <span className="text-lg font-semibold">{c}</span>
              <span className="text-xs text-muted">{COST_SYMBOL[c]}</span>
            </button>
          ))}
        </div>
        <button type="button" onClick={onClose} className="mt-2 w-full min-h-11 text-sm text-muted hover:text-fg">
          Not now — nothing is saved
        </button>
      </div>
    </div>
  )
  return typeof document === 'undefined' ? body : createPortal(body, document.body)
}

/**
 * The currencies the other variations of a listing carry a cost in, most
 * common first. Variations with no cost say nothing.
 */
export function otherCostCurrencies(
  items: readonly { cost?: string | number | null; cost_currency?: string | null }[],
): CostCurrency[] {
  const n: Partial<Record<CostCurrency, number>> = {}
  items.forEach((x) => {
    const raw = String(x.cost ?? '').trim()
    if (!raw || Number.isNaN(Number(raw))) return
    const c = costCurrencyOf(x.cost_currency)
    n[c] = (n[c] ?? 0) + 1
  })
  return (Object.keys(n) as CostCurrency[]).sort((a, b) => (n[b] ?? 0) - (n[a] ?? 0) || COST_CURRENCIES.indexOf(a) - COST_CURRENCIES.indexOf(b))
}

/**
 * The warning when a cost would make a listing's costs a mix of currencies:
 * "Other variations here are in US$ — keep S$?". Null when there is no cost
 * typed, no other cost, or the currency is one the others already use.
 * Never blocks: a listing can hold two currencies on purpose.
 */
export function mixedCurrencyNote(cost: string, currency: CostCurrency, others: readonly CostCurrency[]): string | null {
  if (!cost.trim() || !others.length || others.includes(currency)) return null
  const theirs = others.map((c) => COST_SYMBOL[c]).join(' and ')
  return `Other variations here are in ${theirs} — keep ${COST_SYMBOL[currency]}?`
}

/** The mixed-currency warning, with a one-tap switch to the others' currency. Renders nothing when there is none. */
export function MixedCurrencyNote({
  cost,
  currency,
  others,
  onSwitch,
}: {
  cost: string
  currency: CostCurrency
  others: readonly CostCurrency[]
  onSwitch: (c: CostCurrency) => void
}): ReactNode {
  const note = mixedCurrencyNote(cost, currency, others)
  if (!note) return null
  const to = others[0]!
  return (
    <div role="status" data-mixed-currency className="flex items-center gap-2 rounded-lg border border-warn-line bg-warn-tint px-3 py-1.5">
      <p className="flex-1 min-w-0 text-xs text-warn">{note}</p>
      <button
        type="button"
        onClick={() => onSwitch(to)}
        className="shrink-0 min-h-11 px-3 rounded-lg text-xs font-semibold text-warn border border-warn-line hover:bg-sunken"
      >
        Use {COST_SYMBOL[to]}
      </button>
    </div>
  )
}

/** The currency picker and the cost, kept together so a figure never loses its currency. */
export function useCost() {
  const [cost, setCostState] = useState('')
  // Kept as remembered, used only if offered: a read that brings CNY back
  // brings the remembered CNY back with it.
  const [chosen, setCurrencyState] = useState<CostCurrency>(rememberedCostCurrency)
  /**
   * The currency of a cost copied from the previous variation, shown only
   * while that box holds a figure. It is not this phone's choice: once the
   * box is emptied (by hand, or by the save that clears it) the form is back
   * on `chosen`, so the next variant's cost is never saved in a currency
   * nobody picked for it (review, 9 Dec).
   */
  const [copiedCurrency, setCopiedCurrency] = useState<CostCurrency | null>(null)
  const currency = usableCostCurrency(copiedCurrency ?? chosen, useOfferedCostCurrencies())
  /**
   * A cost copied from the previous variation with its currency ("use
   * previous", 9 Dec). Its currency was chosen when that variation was
   * saved, so saving the same figure in it again asks nothing; it is not
   * this phone's choice, so nothing is remembered and a cost typed later
   * still gets the question.
   */
  const copied = useRef<{ cost: string; currency: CostCurrency } | null>(null)
  const setCost = useCallback((v: string) => {
    setCostState(v)
    if (!v.trim()) {
      copied.current = null
      setCopiedCurrency(null)
    }
  }, [])
  const setCurrency = (c: CostCurrency) => {
    setCopiedCurrency(null)
    setCurrencyState(c)
    rememberCostCurrency(c)
  }
  const { confirm, question } = useCurrencyQuestion()
  const copyCost = useCallback((amount: string, c: CostCurrency) => {
    copied.current = { cost: amount.trim(), currency: c }
    setCostState(amount)
    setCopiedCurrency(c)
  }, [])
  /**
   * The currency to save `cost` in: the one shown when this phone has chosen
   * one, else the answer to the question (also set on the picker). Null when
   * the question was closed unanswered: save nothing.
   */
  const confirmCurrency = useCallback(async (): Promise<CostCurrency | null> => {
    if (!cost.trim()) return currency
    if (copied.current && copied.current.cost === cost.trim() && copied.current.currency === currency) return currency
    const c = await confirm(currency, cost)
    if (c) {
      // The question's answer is this phone's choice, and outranks a copied one.
      setCopiedCurrency(null)
      setCurrencyState(c)
    }
    return c
  }, [confirm, cost, currency])
  return { cost, setCost, currency, setCurrency, copyCost, confirmCurrency, currencyQuestion: question }
}

/**
 * Optional unit cost, in SGD or USD (Brien, 29 Nov) or CNY (Brien, 9 Dec). It
 * goes to the purchase order only, never to TikTok, so leaving it blank never
 * holds up a listing. The three currency buttons and the box share one row;
 * at 320px the box keeps about 90px (tools/ui-audit.mjs, AUDIT_ONLY=cny).
 */
export default function CostField({
  cost,
  onCost,
  currency,
  onCurrency,
  label = 'Cost (optional)',
  disabled = false,
  inputRef,
  fill,
}: {
  cost: string
  onCost: (v: string) => void
  currency: CostCurrency
  onCurrency: (c: CostCurrency) => void
  label?: string
  /** While a sheet is saving or locked: the box must not look editable. */
  disabled?: boolean
  /** The box, for a "use previous" button to refocus. */
  inputRef?: Ref<HTMLInputElement>
  /** "Use previous cost", laid inside the box's right end, and the padding it needs. */
  fill?: { button: ReactNode; pad: string }
}) {
  const offered = useOfferedCostCurrencies()
  // A cost on record in a currency no longer offered still shows its button.
  const shown = offered.includes(currency) ? offered : COST_CURRENCIES.filter((c) => c === currency || offered.includes(c))
  // Said here, under the box: a bad cost stops the List button, and a
  // disabled button with no reason is a dead end mid-stream (review, 29 Nov).
  const problem = cost.includes(',')
    ? 'Use a point for decimals, and no commas: 1500, not 1,500.'
    : (validateCost(cost)[0]?.message ?? '')
  return (
    <div className="space-y-1">
      <div className="flex items-center gap-2">
        <div className="relative flex-1 min-w-0">
          <input
            ref={inputRef}
            inputMode="decimal"
            value={cost}
            disabled={disabled}
            // A decimal comma ("4,50", "4,5") is a decimal point. Any other comma
            // ("1,500") is a thousands separator, left as typed and refused with
            // a message that says so, never read as 1.500.
            onChange={(e) => {
              const v = e.target.value
              onCost(/^\d+,\d{1,2}$/.test(v) ? v.replace(',', '.') : v)
            }}
            aria-invalid={problem ? true : undefined}
            // With "use previous" in the box, a short word leaves its chip room.
            placeholder={fill && !disabled ? label.replace(/ \(optional\)$/, '') : label}
            aria-label={`${label}, in ${currency}`}
            className="w-full bg-sunken border border-line rounded-lg px-3 h-11 text-sm text-fg outline-none focus:border-accent disabled:opacity-40"
            style={fill && !disabled ? { paddingRight: fill.pad } : undefined}
          />
          {!disabled && fill?.button}
        </div>
        <div role="group" aria-label="Cost currency" className="flex shrink-0 rounded-lg border border-line overflow-hidden">
          {shown.map((c) => (
            <button
              key={c}
              type="button"
              onClick={() => onCurrency(c)}
              disabled={disabled}
              aria-pressed={currency === c}
              className={`min-h-11 min-w-14 px-3 text-xs font-medium transition-colors disabled:opacity-40 ${
                currency === c ? 'bg-accent text-fg' : 'bg-sunken text-muted hover:text-fg'
              }`}
            >
              {c}
            </button>
          ))}
        </div>
      </div>
      {problem && (
        <p role="alert" className="text-xs text-bad">
          {problem}
        </p>
      )}
    </div>
  )
}
