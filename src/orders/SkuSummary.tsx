import { useEffect, useRef, useState } from 'react'
import { api, ApiError, type DateWindow, type ListingOrders, type SkuOrder, type SkuOrders } from '../lib/api'
import CopyId from '../ui/CopyId'
import Icon from '../ui/Icon'
import { COLUMN_HELP, FREIGHT_NOTE, lostFirst, skuRow, skuTotals, type SkuRow, type SkuTotals } from './skuSummary'

/**
 * A listing's variations, opened (Brien, 9 Dec): per SKU the cost in S$,
 * total sold, cancelled | returned, net sold, price per unit, revenue and
 * profit, with a totals line; and a tap on a SKU opens the orders behind it.
 *
 * One component for both looks and every width, so the figures cannot drift
 * between two copies. A table from md (iPad and up), sized to fit an iPad's
 * 834px portrait width without scrolling sideways; a card per SKU on a phone,
 * the seven figures in a grid of label-over-value cells.
 *
 * The figures are worked out in skuSummary.ts with the Profit tab's own
 * functions. Buyer details (admins only) are read when a SKU is opened and
 * held only by that open panel: nothing here stores or logs them.
 */
/** Tailwind's md, as a value: the table or the cards, never both. */
const WIDE = '(min-width: 768px)'

/**
 * Which layout is on screen, following a rotation. Only ONE is rendered, not
 * both with one hidden by CSS: each holds the open SKU's order panel, and two
 * mounted panels would ask TikTok for the same buyers twice.
 */
function useWide(): boolean {
  const query = () => (typeof window !== 'undefined' && window.matchMedia ? window.matchMedia(WIDE) : null)
  const [wide, setWide] = useState(() => query()?.matches ?? true)
  useEffect(() => {
    const q = query()
    if (!q) return
    const on = () => setWide(q.matches)
    on()
    q.addEventListener?.('change', on)
    return () => q.removeEventListener?.('change', on)
  }, [])
  return wide
}

export default function SkuSummary({ detail, win }: { detail: ListingOrders; win: DateWindow }) {
  const wide = useWide()
  // Anything cancelled or returned on top (Brien, 10 Dec), then as before.
  const rows = lostFirst(detail.variations.map(skuRow))
  const totals = skuTotals(rows)
  const [open, setOpen] = useState<string | null>(null)
  const toggle = (key: string) => setOpen((was) => (was === key ? null : key))
  const help = (k: string) => COLUMN_HELP.find((c) => c.key === k)!

  return (
    <div className="space-y-2" data-sku-summary>
      <TopLine t={totals} orders={detail.order_count} />
      {/* iPad and up: one table, no sideways scroll. */}
      {wide ? (
        <table className="w-full table-fixed text-xs" data-sku-table>
          <colgroup>
            <col />
            <col className="w-[64px]" />
            <col className="w-[48px]" />
            <col className="w-[68px]" />
            <col className="w-[58px]" />
            <col className="w-[64px]" />
            <col className="w-[84px]" />
            <col className="w-[80px]" />
            <col className="w-[36px]" />
          </colgroup>
          <thead>
            <tr className="text-faint text-left">
              <th className="font-normal pb-1.5 pr-2">SKU</th>
              {(['cost', 'gross', 'cxl', 'net', 'price', 'revenue', 'profit'] as const).map((k) => (
                <th key={k} scope="col" title={help(k).help} className="font-normal pb-1.5 pl-1.5 text-right">
                  <abbr title={help(k).help} className="no-underline cursor-help">
                    {headerText(k)}
                  </abbr>
                </th>
              ))}
              <th className="pb-1.5">
                <span className="sr-only">Orders</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <TableRow
                key={r.key}
                r={r}
                open={open === r.key}
                onToggle={() => toggle(r.key)}
                listingId={detail.listing_id}
                win={win}
              />
            ))}
          </tbody>
          <tfoot>
            <tr className="border-t border-line text-fg font-medium" data-sku-totals>
              <td className="py-2 pr-2">
                Total
                <span className="block text-[11px] font-normal text-faint">
                  {detail.order_count} order
                  {detail.order_count === 1 ? '' : 's'}
                </span>
              </td>
              {/* Not a unit cost like the rows above: labelled on screen, as a
                  title never shows on a touch screen. */}
              <td className="py-2 pl-1.5 text-right tabular-nums" data-total-cost>
                {totals.cost === null ? <span className="text-faint">—</span> : num(totals.cost)}
                <span className="block text-[11px] font-normal text-faint">total cost</span>
                {totals.cost !== null && totals.uncosted > 0 && (
                  <span className="block text-[11px] font-normal text-warn">{totals.uncosted} no cost</span>
                )}
              </td>
              <td className="py-2 pl-1.5 text-right tabular-nums">{totals.gross}</td>
              <td className="py-2 pl-1.5 text-right tabular-nums">
                {totals.cancelled} | {totals.returned}
              </td>
              <td className="py-2 pl-1.5 text-right tabular-nums">
                {totals.net}
                {totals.pending > 0 && (
                  <span className="block text-[11px] font-normal text-warn">+{totals.pending} pending</span>
                )}
              </td>
              <td className="py-2 pl-1.5 text-right tabular-nums">{totals.price === null ? '—' : num(totals.price)}</td>
              <td className="py-2 pl-1.5 text-right tabular-nums">{num(totals.revenue)}</td>
              <td className="py-2 pl-1.5 text-right tabular-nums">
                <ProfitText value={totals.profit} />
                {totals.uncosted > 0 && (
                  <span className="block text-[11px] font-normal text-warn">{totals.uncosted} no cost</span>
                )}
              </td>
              <td />
            </tr>
          </tfoot>
        </table>
      ) : (
        /* Phones: a card per SKU. */
        <ul className="space-y-2" data-sku-cards>
          <li className="text-[11px] text-faint">All money in S$ (SGD)</li>
          {rows.map((r) => (
            <SkuCard
              key={r.key}
              r={r}
              open={open === r.key}
              onToggle={() => toggle(r.key)}
              listingId={detail.listing_id}
              win={win}
            />
          ))}
          <li className="rounded-xl border border-line px-3 py-2" data-sku-totals>
            <p className="text-[13px] font-semibold text-fg">
              Total · {detail.order_count} order
              {detail.order_count === 1 ? '' : 's'}
            </p>
            <TotalsGrid t={totals} />
          </li>
        </ul>
      )}

      <p className="text-xs text-faint" data-freight-note>
        * {FREIGHT_NOTE}
      </p>

      <p className="text-xs text-faint">
        {totals.net} sold across {detail.order_count} order
        {detail.order_count === 1 ? '' : 's'} · S${num(totals.revenue)}
        {totals.uncosted > 0 && (
          <span className="text-warn">
            {' '}
            · profit leaves out {totals.uncosted} SKU
            {totals.uncosted === 1 ? '' : 's'} with no cost
          </span>
        )}
      </p>

      <details className="text-xs" data-sku-legend>
        <summary className="min-h-11 inline-flex items-center cursor-pointer text-muted">What the columns mean</summary>
        <dl className="mt-1 space-y-1.5 md:max-w-2xl">
          {COLUMN_HELP.map((c) => (
            <div key={c.key}>
              <dt className="inline font-medium text-fg2">{c.label}: </dt>
              <dd className="inline text-faint">{c.help}</dd>
            </div>
          ))}
          <div>
            <dt className="inline font-medium text-fg2">Orders: </dt>
            <dd className="inline text-faint">
              Tap a SKU to see its orders. Buyer name, TikTok username and phone are shown to admins only, read from
              TikTok when opened and kept nowhere; TikTok hides them on some orders.
            </dd>
          </div>
        </dl>
      </details>
    </div>
  )
}

function headerText(k: string): string {
  return (
    {
      cost: 'Cost S$',
      gross: 'Total',
      cxl: 'Cxl | Ret',
      net: 'Net',
      price: 'Price',
      revenue: 'Revenue S$',
      profit: 'Profit S$*',
    }[k] ?? k
  )
}

/** "1,234.50", no symbol: the column or label says S$. */
function num(n: number): string {
  const s = Math.abs(n).toLocaleString('en-SG', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })
  return n < 0 ? `−${s}` : s
}

function ProfitText({ value, noCost = false }: { value: number | null; noCost?: boolean }) {
  if (value === null) return <span className="text-faint">{noCost ? 'no cost' : '—'}</span>
  return <span className={value < 0 ? 'text-bad' : 'text-fg'}>{num(value)}</span>
}

function CostText({ r }: { r: SkuRow }) {
  if (r.cost === null) return <span className="text-warn">no cost</span>
  return <span title={`Typed as ${r.costTyped}`}>{num(r.cost)}</span>
}

function TableRow({
  r,
  open,
  onToggle,
  listingId,
  win,
}: {
  r: SkuRow
  open: boolean
  onToggle: () => void
  listingId: string
  win: DateWindow
}) {
  return (
    <>
      <tr className="border-t border-hair cursor-pointer align-top" onClick={onToggle} data-sku-row={r.key}>
        <td className="pr-2 min-w-0">
          <button
            type="button"
            aria-expanded={open}
            aria-label={`Orders for ${r.sku || r.variation}`}
            className="w-full min-h-11 text-left flex flex-col justify-center min-w-0"
          >
            <span className="block font-mono text-identifier truncate">{r.sku || '—'}</span>
            <span className="block text-[11px] text-muted truncate">{r.variation}</span>
          </button>
        </td>
        <td className="py-3 pl-1.5 text-right tabular-nums">
          <CostText r={r} />
        </td>
        <td className="py-3 pl-1.5 text-right tabular-nums text-fg2">{r.gross}</td>
        <td className="py-3 pl-1.5 text-right tabular-nums text-fg2">
          <LostPill r={r} />
        </td>
        <td className="py-3 pl-1.5 text-right tabular-nums text-fg">
          {r.net}
          {r.pending > 0 && <span className="block text-[11px] text-warn">+{r.pending} pending</span>}
        </td>
        <td className="py-3 pl-1.5 text-right tabular-nums text-fg2">{r.price === null ? '—' : num(r.price)}</td>
        <td className="py-3 pl-1.5 text-right tabular-nums text-fg2">{num(r.revenue)}</td>
        <td className="py-3 pl-1.5 text-right tabular-nums">
          <ProfitText value={r.profit} noCost={r.cost === null} />
        </td>
        <td className="py-3 text-right text-faint">
          <span className={`inline-block transition-transform ${open ? 'rotate-90' : ''}`} aria-hidden="true">
            <Icon name="chevron-right" size={14} />
          </span>
        </td>
      </tr>
      {open && (
        <tr>
          <td colSpan={9} className="pb-3">
            <SkuOrdersPanel listingId={listingId} skuKey={r.key} win={win} />
          </td>
        </tr>
      )}
    </>
  )
}

function SkuCard({
  r,
  open,
  onToggle,
  listingId,
  win,
}: {
  r: SkuRow
  open: boolean
  onToggle: () => void
  listingId: string
  win: DateWindow
}) {
  return (
    <li className="rounded-xl border border-hair" data-sku-row={r.key}>
      <div onClick={onToggle} className="px-3 pt-1 pb-2.5 cursor-pointer">
        <button
          type="button"
          aria-expanded={open}
          aria-label={`Orders for ${r.sku || r.variation}`}
          className="w-full min-h-11 flex items-center gap-2 text-left min-w-0"
        >
          <span className="font-mono text-[13px] text-identifier shrink-0">{r.sku || '—'}</span>
          <span className="flex-1 min-w-0 truncate text-xs text-muted">{r.variation}</span>
          <span className={`shrink-0 text-faint transition-transform ${open ? 'rotate-90' : ''}`} aria-hidden="true">
            <Icon name="chevron-right" size={14} />
          </span>
        </button>
        <dl className="grid grid-cols-3 min-[360px]:grid-cols-4 gap-x-2 gap-y-1.5">
          <Metric label="Cost" title={COLUMN_HELP[0]?.help}>
            <CostText r={r} />
          </Metric>
          <Metric label="Total">{r.gross}</Metric>
          <Metric label="Cxl | Ret">
            <LostPill r={r} />
          </Metric>
          <Metric label="Net">
            {r.net}
            {r.pending > 0 && <span className="text-warn text-[11px]"> +{r.pending}</span>}
          </Metric>
          <Metric label="Price">{r.price === null ? '—' : num(r.price)}</Metric>
          <Metric label="Revenue">{num(r.revenue)}</Metric>
          <Metric label="Profit*">
            <ProfitText value={r.profit} noCost={r.cost === null} />
          </Metric>
        </dl>
      </div>
      {open && (
        <div className="border-t border-hair px-3 py-2">
          <SkuOrdersPanel listingId={listingId} skuKey={r.key} win={win} />
        </div>
      )}
    </li>
  )
}

/**
 * A row's "cancelled | returned", as a pill when either is not zero: amber
 * for cancelled only, red once anything came back (a refund is money out).
 */
function LostPill({ r }: { r: SkuRow }) {
  if (!r.cancelled && !r.returned) return <span>0 | 0</span>
  const tone = r.returned ? 'border-bad-line bg-bad-tint text-bad' : 'border-warn-line bg-warn-tint text-warn'
  return (
    <span
      data-lost
      title={`${r.cancelled} cancelled, ${r.returned} returned`}
      className={`inline-block rounded-md border px-1 font-semibold whitespace-nowrap ${tone}`}
    >
      {r.cancelled} | {r.returned}
    </span>
  )
}

/** The listing in one line, above the table: what was ordered, lost, kept and taken. */
function TopLine({ t, orders }: { t: SkuTotals; orders: number }) {
  const bit = (s: string) => <span className="whitespace-nowrap">{s}</span>
  return (
    <p className="text-xs text-muted tabular-nums" data-sku-topline>
      {bit(`${t.gross} ordered`)} · {bit(`${orders} order${orders === 1 ? '' : 's'}`)}
      {t.cancelled > 0 && (
        <>
          {' · '}
          <span className="text-warn font-semibold whitespace-nowrap">{t.cancelled} cancelled</span>
        </>
      )}
      {t.returned > 0 && (
        <>
          {' · '}
          <span className="text-bad font-semibold whitespace-nowrap">{t.returned} returned</span>
        </>
      )}
      {t.pending > 0 && <> · {bit(`${t.pending} pending`)}</>}
      {' · '}
      <span className="text-fg font-semibold whitespace-nowrap">{t.net} net</span> · {bit(`S$${num(t.revenue)}`)}
    </p>
  )
}

function TotalsGrid({ t }: { t: SkuTotals }) {
  return (
    <dl className="mt-1 grid grid-cols-3 min-[360px]:grid-cols-4 gap-x-2 gap-y-1.5">
      <Metric label="Total cost">
        {t.cost === null ? '—' : num(t.cost)}
        {t.cost !== null && t.uncosted > 0 && <span className="block text-[11px] text-warn">{t.uncosted} no cost</span>}
      </Metric>
      <Metric label="Total">{t.gross}</Metric>
      <Metric label="Cxl | Ret">
        {t.cancelled} | {t.returned}
      </Metric>
      <Metric label="Net">
        {t.net}
        {t.pending > 0 && <span className="text-warn text-[11px]"> +{t.pending}</span>}
      </Metric>
      <Metric label="Price">{t.price === null ? '—' : num(t.price)}</Metric>
      <Metric label="Revenue">{num(t.revenue)}</Metric>
      <Metric label="Profit*">
        <ProfitText value={t.profit} />
        {t.uncosted > 0 && <span className="block text-[11px] text-warn">{t.uncosted} no cost</span>}
      </Metric>
    </dl>
  )
}

function Metric({ label, title, children }: { label: string; title?: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0" title={title}>
      <dt className="text-[11px] text-faint truncate">{label}</dt>
      <dd className="text-[13px] tabular-nums text-fg2 truncate">{children}</dd>
    </div>
  )
}

/**
 * The orders behind one SKU, read when it is opened and on nothing else.
 * Buyer details exist only in this component's state while it is open.
 */
export function SkuOrdersPanel({ listingId, skuKey, win }: { listingId: string; skuKey: string; win: DateWindow }) {
  const [data, setData] = useState<SkuOrders | null>(null)
  const [error, setError] = useState('')
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    setData(null)
    setError('')
    api
      .skuOrders(listingId, skuKey, win)
      .then((d) => alive.current && setData(d))
      .catch((e: unknown) => alive.current && setError(e instanceof ApiError ? e.display : String(e)))
    return () => {
      alive.current = false
    }
  }, [listingId, skuKey, win])

  if (error) return <p className="text-xs text-bad py-2">{error}</p>
  if (!data) return <p className="text-xs text-faint py-2">Loading orders…</p>
  if (!data.orders.length) return <p className="text-xs text-faint py-2">No orders for this SKU in this window.</p>
  return (
    <div data-sku-orders>
      {data.buyers !== 'shown' && (
        <p className="text-[11px] text-faint pt-1">Buyer name, username and phone are shown to admins only.</p>
      )}
      <ul className="divide-y divide-hair">
        {data.orders.map((o) => (
          <OrderLine key={o.order_id} o={o} admin={data.buyers === 'shown'} />
        ))}
      </ul>
    </div>
  )
}

const HIDDEN = 'hidden by TikTok'

/**
 * '' is TikTok sending the nickname blank: hidden. null is its reply having no
 * buyer_nickname at all, which is "not sent", not something TikTok hid.
 */
export function usernameText(u: string | null | undefined): string {
  if (u === null || u === undefined) return 'username not sent by TikTok'
  return u ? `@${u}` : `username ${HIDDEN}`
}

/** A masked number ("(+65)9***01") is not worth copying: Copy only for a whole one. */
export function copyablePhone(p: string | undefined): boolean {
  return !!p && !p.includes('*')
}

function outcomeText(o: SkuOrder): string {
  return Object.entries(o.outcomes)
    .map(([w, n]) => `${n} ${w}`)
    .join(' · ')
}

function OrderLine({ o, admin }: { o: SkuOrder; admin: boolean }) {
  const lost = Object.keys(o.outcomes).some((w) => w !== 'sold')
  const b = o.buyer
  return (
    <li className="py-1.5 md:flex md:items-start md:gap-2" data-order={o.order_id}>
      <div className="md:flex-1 min-w-0 text-xs space-y-0.5">
        {/* The ID alone on its line, so a 320px phone never cuts it short. */}
        <p className="font-mono text-fg whitespace-nowrap">{o.order_id}</p>
        {/* Wraps rather than truncating: the outcome is the word that says
            whether the units were sold, cancelled or refunded, and a 320px
            phone cut it to "1 refu…" (review, 9 Dec). */}
        <p className="min-w-0 break-words text-muted" data-order-meta>
          <span className="text-faint">{o.created_at_sgt || 'time unknown'}</span> · Qty {o.qty} ·{' '}
          <span className={`whitespace-nowrap ${lost ? 'text-warn' : 'text-fg2'}`} data-outcome>
            {outcomeText(o)}
          </span>
        </p>
        <p className="min-w-0 truncate text-ghost">{o.status}</p>
        {admin && b && (
          <div data-buyer>
            <p className="min-w-0 truncate text-fg2">{b.name || HIDDEN}</p>
            <p className="min-w-0 truncate text-muted">{usernameText(b.username)}</p>
            <p className="min-w-0 truncate text-muted">{b.phone || `phone ${HIDDEN}`}</p>
          </div>
        )}
        {admin && !b && o.buyer_missing && <p className="min-w-0 truncate text-faint">{o.buyer_missing}</p>}
      </div>
      {/* Under the details on a phone, so names and numbers get the full
          width; beside them from md. */}
      <div className="shrink-0 flex gap-1 -ml-2.5 md:ml-0 md:flex-col md:items-end">
        <CopyId id={o.order_id} label="order ID" word="Copy ID" />
        {admin && b && copyablePhone(b.phone) && <CopyId id={b.phone} label="phone" word="Copy phone" />}
      </div>
    </li>
  )
}
