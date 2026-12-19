import { RATES, listPrice, unitCosts } from '../profit/calc'
import { useRates } from '../profit/rates'

/**
 * Prices: a price-break table for the India livestream.
 *
 * Brien, 3 Dec 2026: one look-up table instead of working out each item.
 * Supplier cost in US$ from US$2 in US$0.50 steps to US$30, then US$5 steps to US$100; every row assumes J&T
 * delivery at 5 kg and 0.01 CBM of sea freight, and no affiliate. The prices
 * come from the same maths as the Profit tab (calc.ts, checked against the
 * India Livestream Profit Calculator sheet): agent 5%, US$1 = S$1.30, sea
 * freight, TikTok's fees and output GST, then rounded UP to the next price
 * ending in .88 (…8 from S$108), so every price makes at least its margin.
 *
 * Pure: no backend call and nothing stored, so it cannot slow anything else.
 */

export const ASSUME = { kg: 5, cbm: 0.01 } as const

/** Off-grid costs we actually buy at, shown in their place (Brien, 3 Dec 2026: the US$4.25 cushions). */
export const EXTRA_COSTS: readonly number[] = [4.25]

/** US$2 to US$30 in 50¢ steps, then US$35 to US$100 in US$5 steps (Brien, 3 Dec 2026), plus EXTRA_COSTS. */
export const COSTS: readonly number[] = [
  ...new Set([
    ...Array.from({ length: 57 }, (_, i) => 2 + i * 0.5),
    ...Array.from({ length: 14 }, (_, i) => 35 + i * 5),
    ...EXTRA_COSTS,
  ]),
].sort((a, b) => a - b)
/**
 * The three margin columns: the sheet's target net margin in the middle, five
 * points either side (30%, 35%, 40% at today's 35%). Follows Settings, so the
 * target column is always there and always marked.
 */
export function margins(target = RATES.target): [number, number, number] {
  const r = (m: number) => Math.round(m * 1e4) / 1e4
  return [r(target - 0.05), r(target), r(target + 0.05)]
}

export type PriceRow = { cost: number; landed: number; prices: (number | null)[] }

export function priceRows(): PriceRow[] {
  const rows: PriceRow[] = []
  for (const cost of COSTS) {
    const c = unitCosts({ cost, currency: 'USD', cbm: ASSUME.cbm, kg: ASSUME.kg, delivery: 'jnt' })
    if (!c) continue
    rows.push({ cost, landed: c.total, prices: margins().map((m) => listPrice(c.total, m, false)) })
  }
  return rows
}

const money = (n: number) => n.toFixed(2)
const pct = (m: number) => `${+(m * 100).toFixed(2)}%`

export default function Prices() {
  useRates() // re-render when the sheet's rates arrive or change
  const rows = priceRows()
  const cols = margins()
  const target = 1
  return (
    <div className="flex flex-col gap-3 pb-2">
      <section className="bg-raised border border-line2 rounded-xl p-3">
        <h1 className="text-base font-semibold text-fg">Price breaks</h1>
        <p className="mt-1 text-xs text-muted leading-relaxed">
          TikTok selling price (S$) for each supplier cost, at {pct(cols[0])}, {pct(cols[1])} and {pct(cols[2])} net margin.
          Assumes J&amp;T at {ASSUME.kg} kg, {ASSUME.cbm} CBM sea freight, no affiliate. Prices round up
          to the next .88, so each one makes at least its margin.
        </p>
      </section>

      <div className="bg-raised border border-line2 rounded-xl overflow-hidden">
        <table className="w-full text-sm tabular-nums">
          <thead className="sticky top-0 bg-sunken text-xs text-muted">
            <tr>
              <th scope="col" className="text-left font-semibold px-3 py-2">Cost US$</th>
              <th scope="col" className="text-right font-semibold px-2 py-2">Landed S$</th>
              {cols.map((m, i) => (
                <th
                  key={m}
                  scope="col"
                  className={`text-right font-semibold px-3 py-2 ${i === target ? 'text-accent' : ''}`}
                >
                  {pct(m)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.cost} className="border-t border-line">
                <th scope="row" className="text-left font-semibold text-fg px-3 py-2">
                  {money(r.cost)}
                </th>
                <td className="text-right text-faint px-2 py-2">{money(r.landed)}</td>
                {r.prices.map((p, i) => (
                  <td
                    key={i}
                    className={`text-right px-3 py-2 ${i === target ? 'text-fg font-semibold' : 'text-muted'}`}
                  >
                    {p == null ? '—' : money(p)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-[11px] text-faint px-1">
        Landed = supplier cost + {pct(RATES.agent)} agent at S${RATES.fx} per US$, plus sea freight and J&amp;T. Same maths as the Profit tab.
      </p>
    </div>
  )
}
