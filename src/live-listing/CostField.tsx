import { useState } from 'react'
import { COST_CURRENCIES, type CostCurrency } from '../lib/tiktok-rules'

const CURRENCY_KEY = 'tikshop:cost-currency'

/** The currency this phone last used for a cost, SGD if none. */
export function rememberedCostCurrency(): CostCurrency {
  try {
    const saved = localStorage.getItem(CURRENCY_KEY)
    return saved === 'USD' ? 'USD' : 'SGD'
  } catch {
    return 'SGD'
  }
}

/** The currency picker and the cost, kept together so a figure never loses its currency. */
export function useCost() {
  const [cost, setCost] = useState('')
  const [currency, setCurrencyState] = useState<CostCurrency>(rememberedCostCurrency)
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
 * Optional unit cost, in SGD or USD (Brien, 29 Nov). It goes to the purchase
 * order only, never to TikTok, so leaving it blank never holds up a listing.
 */
export default function CostField({
  cost,
  onCost,
  currency,
  onCurrency,
  label = 'Cost (optional)',
}: {
  cost: string
  onCost: (v: string) => void
  currency: CostCurrency
  onCurrency: (c: CostCurrency) => void
  label?: string
}) {
  return (
    <div className="flex items-center gap-2">
      <input
        inputMode="decimal"
        value={cost}
        onChange={(e) => onCost(e.target.value.replace(',', '.'))}
        placeholder={label}
        aria-label={`${label}, in ${currency}`}
        className="flex-1 min-w-0 bg-sunken border border-line rounded-lg px-3 h-11 text-sm text-fg outline-none focus:border-accent"
      />
      <div role="group" aria-label="Cost currency" className="flex shrink-0 rounded-lg border border-line overflow-hidden">
        {COST_CURRENCIES.map((c) => (
          <button
            key={c}
            type="button"
            onClick={() => onCurrency(c)}
            aria-pressed={currency === c}
            className={`min-h-11 min-w-14 px-3 text-xs font-medium transition-colors ${
              currency === c ? 'bg-accent text-fg' : 'bg-sunken text-muted hover:text-fg'
            }`}
          >
            {c}
          </button>
        ))}
      </div>
    </div>
  )
}
