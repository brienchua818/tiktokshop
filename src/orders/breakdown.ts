import type { OrderSummary } from '../lib/api'
import { money } from '../live-sales/liveSales'
import { tallyOf } from './tally'

/**
 * Gross to net, for the Orders screen (Studio, 6 Dec).
 *
 * Brien: "show gross and net sales after the returns and cancellations so we
 * can see a better picture of what's happening". The backend already sends
 * every bucket (`summary.totals`, filled by `addLine_` in Orders.gs), so this
 * is arithmetic on figures it sent, never a second opinion on them.
 *
 * What each line means, from the backend rather than from the label. The
 * labels are the words the listing cards on the same screen already use for
 * the same buckets (unsoldText / otherBuckets in tally.ts), so one thing has
 * one name:
 *
 *   Gross sales     ordered_*: every line a buyer put in an order in the window,
 *                   whatever became of it — plus lines with no created date,
 *                   which orderSummary_ keeps in every window.
 *   Cancelled       cancelled_* minus unpaid_*: CANCELLED/CANCEL lines. TikTok
 *                   returns the units to stock.
 *   Awaiting pay.   unpaid_*: UNPAID lines. Inside cancelled_* on the backend
 *                   (a breakdown, not a bucket), so taken out of it here and
 *                   shown apart: nobody cancelled them. An older backend does
 *                   not split it, and then the one line says "Cancelled or
 *                   unpaid" because that is what the figure is.
 *   Refunded        refunded_*: the line's return/refund is COMPLETE or approved
 *                   (RETURN_STATUS_MEANING 'refunded'), refund-only included.
 *                   Counted at the line's full sale price × qty (addLine_),
 *                   not TikTok's refund_total, so a partial refund counts in
 *                   full: this is the export's pay basis, not TikTok's
 *                   settlement. Matched against the whole Returns tab, so a
 *                   past window's net still falls as later refunds arrive.
 *                   Overrides any order status, because a refunded line still
 *                   reads DELIVERED.
 *   Returning       at_risk_*: a paid line with a return, refund-only or
 *                   replacement request open and undecided. Not in net until
 *                   it is decided.
 *   On hold         held_*: paid, inside the window where the buyer alone can
 *                   still cancel. Not in net yet.
 *   Unconfirmed     unknown_*: a line status the backend does not recognise.
 *                   Never counted as sold.
 *   Net sales       sold_*: kept. The Sales tile, total_revenue, and what the
 *                   export pays a factory on.
 *
 * All arithmetic is in whole cents, so the lines add up to the cent on the
 * screen. If they ever do not — a backend that rounds differently, a summary
 * whose total_revenue is not its own sold_value — the difference is shown as
 * its own line rather than absorbed into one of the others.
 */
export interface BreakdownRow {
  key: 'gross' | 'cancelled' | 'unpaid' | 'refunded' | 'at_risk' | 'held' | 'unknown' | 'residual' | 'net'
  label: string
  units: number
  /** Whole cents, positive for a deduction. */
  cents: number
  /** The amount as shown: "−$1,358.00" for a deduction, "$29,412.55" for gross and net. */
  amount: string
  /** Share of gross, "4.1%"; '' for gross itself or when gross is zero. */
  pct: string
}

export interface Breakdown {
  rows: BreakdownRow[]
  /** The one-line note under the card: what % means and what is not yet in net. */
  note: string
}

const cents = (v: number) => Math.round((Number.isFinite(v) ? v : 0) * 100)

/** "4.1%", "<0.1%" for a sliver, "" when there is no gross to divide by. */
export function pctOf(part: number, whole: number): string {
  if (whole <= 0) return ''
  const p = (part / whole) * 100
  if (p > 0 && p < 0.05) return '<0.1%'
  const s = p.toFixed(1)
  return `${s.replace(/\.0$/, '')}%`
}

/** A deduction as shown: "−$5.00", "$0.00", or "+$0.01" for a negative one. */
function deduction(c: number): string {
  if (c > 0) return `−${money(c / 100)}`
  if (c < 0) return `+${money(-c / 100)}`
  return money(0)
}

/**
 * The rows, or null when there is nothing to break down: an older backend
 * that sends no `totals`, or a window with nothing ordered in it.
 */
export function salesBreakdown(
  s: Pick<OrderSummary, 'totals' | 'total_revenue' | 'total_units'> | null | undefined,
): Breakdown | null {
  if (!s || !s.totals) return null
  const t = tallyOf(s.totals)
  const gross = cents(t.ordered_value)
  if (t.ordered_units <= 0 && gross === 0) return null

  const split = typeof s.totals.unpaid_units === 'number' || typeof s.totals.unpaid_value === 'number'
  const cancelledAll = cents(t.cancelled_value)
  const unpaidC = split ? Math.min(Math.max(0, cents(Number(s.totals.unpaid_value) || 0)), cancelledAll) : 0
  const unpaidU = split ? Math.min(Math.max(0, Number(s.totals.unpaid_units) || 0), t.cancelled_units) : 0

  const net = cents(s.total_revenue)
  const netUnits = Number.isFinite(s.total_units) ? s.total_units : t.sold_units

  type Spec = [BreakdownRow['key'], string, number, number, boolean]
  const specs: Spec[] = [
    // Cancelled and Refunded always show, even at $0: a 0% rate is an answer.
    ['cancelled', split ? 'Cancelled' : 'Cancelled or unpaid', t.cancelled_units - unpaidU, cancelledAll - unpaidC, true],
    ['unpaid', 'Awaiting payment', unpaidU, unpaidC, false],
    ['refunded', 'Refunded', t.refunded_units, cents(t.refunded_value), true],
    ['at_risk', 'Returning', t.at_risk_units, cents(t.at_risk_value), false],
    ['held', 'On hold', t.held_units, cents(t.held_value), false],
    ['unknown', 'Unconfirmed', t.unknown_units, cents(t.unknown_value), false],
  ]
  const deductions = specs.filter(([, , u, c, always]) => always || u !== 0 || c !== 0)

  const rows: BreakdownRow[] = [
    { key: 'gross', label: 'Gross sales', units: t.ordered_units, cents: gross, amount: money(gross / 100), pct: '' },
    ...deductions.map(([key, label, units, c]) => ({
      key, label, units, cents: c, amount: deduction(c), pct: pctOf(c, gross),
    })),
  ]

  const residualC = gross - deductions.reduce((a, [, , , c]) => a + c, 0) - net
  const residualU = t.ordered_units - deductions.reduce((a, [, , u]) => a + u, 0) - netUnits
  if (residualC !== 0 || residualU !== 0) {
    rows.push({
      key: 'residual', label: 'Not reconciled', units: residualU, cents: residualC,
      amount: deduction(residualC), pct: pctOf(residualC, gross),
    })
  }
  rows.push({ key: 'net', label: 'Net sales', units: netUnits, cents: net, amount: money(net / 100), pct: pctOf(net, gross) })

  const pending = [
    unpaidC || unpaidU ? 'awaiting payment' : '',
    t.at_risk_units || cents(t.at_risk_value) ? 'returning' : '',
    t.held_units || cents(t.held_value) ? 'on hold' : '',
  ].filter(Boolean)
  const list = pending.length > 1 ? `${pending.slice(0, -1).join(', ')} and ${pending[pending.length - 1]}` : (pending[0] ?? '')
  const note =
    '% of gross. Gross is every order line in this window (plus any without a date); net is what was kept. ' +
    'Refunds count whenever they happen, each refunded line at its full sale price, so a partial refund counts in full.' +
    (list ? ` ${list.charAt(0).toUpperCase()}${list.slice(1)} ${pending.length > 1 ? 'are' : 'is'} not in net until settled.` : '')

  return { rows, note }
}
