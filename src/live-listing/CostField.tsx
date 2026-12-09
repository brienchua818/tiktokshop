import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { COST_CURRENCIES, validateCost, type CostCurrency } from '../lib/tiktok-rules'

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

/** The currency picker and the cost, kept together so a figure never loses its currency. */
export function useCost() {
  const [cost, setCost] = useState('')
  // Kept as remembered, used only if offered: a read that brings CNY back
  // brings the remembered CNY back with it.
  const [chosen, setCurrencyState] = useState<CostCurrency>(rememberedCostCurrency)
  const currency = usableCostCurrency(chosen, useOfferedCostCurrencies())
  const setCurrency = (c: CostCurrency) => {
    setCurrencyState(c)
    try {
      localStorage.setItem(CURRENCY_KEY, c)
    } catch {
      /* private mode: it is remembered for this screen only */
    }
  }
  return { cost, setCost, currency, setCurrency }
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
}: {
  cost: string
  onCost: (v: string) => void
  currency: CostCurrency
  onCurrency: (c: CostCurrency) => void
  label?: string
  /** While a sheet is saving or locked: the box must not look editable. */
  disabled?: boolean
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
        <input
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
          placeholder={label}
          aria-label={`${label}, in ${currency}`}
          className="flex-1 min-w-0 bg-sunken border border-line rounded-lg px-3 h-11 text-sm text-fg outline-none focus:border-accent disabled:opacity-40"
        />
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
