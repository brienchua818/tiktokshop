import { useEffect, useMemo, useRef, useState } from 'react'
import {
  RATES,
  listPrice,
  targetFor,
  targetPrice,
  nearestEnding,
  netProfit,
  stepEnding,
  unitCosts,
  verdict,
  type CostInput,
  type Costs,
  type Verdict,
} from './calc'
import { useRates, type RatesState } from './rates'
import { BreakdownDetails, ClearInput, Field, HowWorked, MarginRing, Row, Segmented, Switch, Toggle2 } from './ui'
import { sgBreakdown } from './breakdown'
import ProfitMY from './ProfitMY'
import ProfitList from './ProfitList'

/**
 * Profit: drag the selling price and read both sellers' profit.
 *
 * Brien, 1 Dec 2026: the India livestream's QUICK PRICE sheet as a slider,
 * inside the app. Everything is worked out on the phone from what is typed
 * here, at the rates the Profit Calculator sheet's Settings tab holds
 * (src/profit/rates.ts fetches them in the background; until then, and
 * whenever that fails, the last good copy or the built-in figures stand), so
 * this tab cannot slow or break listing, orders or the push queue. The maths
 * is in calc.ts, checked against the sheet.
 *
 * Supplier costs are typed, never stored centrally: the inputs are kept on
 * this device only, like the theme choice.
 */

const KEY = 'tikshop.profit'
const MARKET_KEY = 'tikshop.profit.market'
const VIEW_KEY = 'tikshop.profit.view'

type Market = 'sg' | 'my'

/**
 * Brien, 12 Dec 2026: a second calculator inside this tab for Sinaran Kayangan,
 * his TikTok Shop Malaysia wall art. Singapore stays the default; the choice is
 * kept on this device.
 */
export default function Profit() {
  const [market, setMarketState] = useState<Market>(() => {
    try {
      return localStorage.getItem(MARKET_KEY) === 'my' ? 'my' : 'sg'
    } catch {
      return 'sg'
    }
  })
  const setMarket = (m: Market) => {
    setMarketState(m)
    try {
      localStorage.setItem(MARKET_KEY, m)
    } catch {
      /* the choice just is not remembered */
    }
  }
  // Brien, 13 Dec 2026: a whole SKU list at once, beside the one-item calculator.
  const [view, setViewState] = useState<'one' | 'list'>(() => {
    try {
      return localStorage.getItem(VIEW_KEY) === 'list' ? 'list' : 'one'
    } catch {
      return 'one'
    }
  })
  const setView = (v: 'one' | 'list') => {
    setViewState(v)
    try {
      localStorage.setItem(VIEW_KEY, v)
    } catch {
      /* not remembered */
    }
  }
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Toggle2
          label="Market"
          value={market}
          options={[['sg', 'SG', 'Singapore'], ['my', 'MY', 'Malaysia · Sinaran Kayangan']]}
          onPick={(v) => setMarket(v as Market)}
        />
        <Toggle2
          label="Work out"
          value={view}
          options={[['one', 'One', 'One item'], ['list', 'List', 'Whole list']]}
          onPick={(v) => setView(v as 'one' | 'list')}
        />
      </div>
      {view === 'list' ? <ProfitList market={market} loadSg={loadSgFields} /> : market === 'sg' ? <ProfitSG /> : <ProfitMY />}
    </div>
  )
}

export type SgFields = Fields
type Fields = {
  cost: string
  currency: 'USD' | 'SGD' | 'CNY'
  cbm: string
  kg: string
  delivery: 'jnt' | 'bulky'
  qty: string
  l: string
  w: string
  h: string
  freight: string
  deliveryFee: string
  freeDelivery: boolean
  /**
   * Brien, 13 Dec 2026: the 5% agent fee applies only when a sourcing agent
   * finds the product for us, so it is off unless switched on. (It shipped on
   * 12 Dec as `agentFee`, on by default; that stored key is ignored, so every
   * phone starts off.)
   */
  sourcingAgent: boolean
}

const START: Fields = {
  freeDelivery: false,
  sourcingAgent: false,
  cost: '5',
  currency: 'USD',
  cbm: '0.02',
  kg: '5',
  delivery: 'jnt',
  qty: '100',
  l: '',
  w: '',
  h: '',
  freight: '',
  deliveryFee: '',
}

type Saved = { fields: Fields; price: number | null; endings: boolean; seller: 'host' | 'aff' }

/** The Singapore calculator's figures as last typed on this phone (the whole-list view prices with them). */
export function loadSgFields(): SgFields {
  return load().fields
}

function load(): Saved {
  const fallback: Saved = { fields: START, price: null, endings: true, seller: 'aff' }
  try {
    const raw = localStorage.getItem(KEY)
    if (!raw) return fallback
    const s = JSON.parse(raw) as Partial<Saved>
    return {
      fields: {
        ...START,
        ...withoutOldAgentKey(s.fields),
        // A currency this version does not offer reads as the default, not as S$.
        currency: ['USD', 'SGD', 'CNY'].includes(String(s.fields?.currency)) ? s.fields!.currency! : START.currency,
        // Only a stored true turns the fee on. The 12 Dec key `agentFee` was saved true on every
        // phone that opened the tab while on was the default, so it says nothing about a choice.
        sourcingAgent: s.fields?.sourcingAgent === true,
      },
      price: typeof s.price === 'number' && s.price > 0 ? s.price : null,
      endings: s.endings !== false,
      seller: s.seller === 'host' ? 'host' : 'aff',
    }
  } catch {
    return fallback
  }
}

/** Stored fields less the 12 Dec `agentFee` key, so it is not saved back. */
function withoutOldAgentKey(fields: Partial<Fields> | undefined): Partial<Fields> {
  const { agentFee: _old, ...rest } = (fields ?? {}) as Partial<Fields> & { agentFee?: unknown }
  void _old
  return rest
}

const num = (s: string): number | null => {
  const v = parseFloat(s)
  return Number.isFinite(v) ? v : null
}
const money = (v: number, dp = 2) =>
  (v < 0 ? '-S$' : 'S$') + Math.abs(v).toLocaleString('en-SG', { minimumFractionDigits: dp, maximumFractionDigits: dp })
const short = (v: number) => money(v, Math.abs(v) >= 100 ? 0 : 2)
function ProfitSG() {
  const saved = useMemo(load, [])
  const [f, setF] = useState<Fields>(saved.fields)
  const [endings, setEndings] = useState(saved.endings)
  const [seller, setSeller] = useState<'host' | 'aff'>(saved.seller)
  const [price, setPriceState] = useState<number | null>(saved.price)
  const [priceText, setPriceText] = useState(saved.price != null ? saved.price.toFixed(2) : '')
  const typing = useRef(false)
  // Re-renders this tab when the sheet's rates arrive or change; calc.ts reads them.
  const rs = useRates()

  const input: CostInput = {
    cost: num(f.cost),
    currency: f.currency,
    cbm: num(f.cbm),
    kg: num(f.kg),
    delivery: f.delivery,
    dims: [num(f.l), num(f.w), num(f.h)],
    freightOverride: num(f.freight),
    deliveryOverride: num(f.deliveryFee),
    freeDelivery: f.freeDelivery,
    agentFee: f.sourcingAgent,
  }
  const costs = unitCosts(input)
  const qty = Math.max(1, Math.round(num(f.qty) ?? 1))

  const marks = useMemo(() => {
    if (!costs) return null
    return {
      hostEven: listPrice(costs.total, 0, false),
      host: targetPrice(costs.total, false),
      affEven: listPrice(costs.total, 0, true),
      aff: targetPrice(costs.total, true),
    }
  }, [costs?.total, rs]) // eslint-disable-line react-hooks/exhaustive-deps

  // The slider's range: from a little under break-even to well past the affiliate's target price.
  const range = useMemo(() => {
    if (!costs || !marks) return { lo: 1, hi: 100 }
    const lo = Math.max(0.5, (marks.hostEven ?? costs.total) * 0.65)
    const hostTop = (marks.host ?? costs.total * 2) * 2.2
    const hi = Math.max(marks.aff ? marks.aff * 1.6 : hostTop, hostTop)
    return { lo, hi }
  }, [costs?.total, marks]) // eslint-disable-line react-hooks/exhaustive-deps

  // A new product (anything but the quantity) starts at its 35% we-host price.
  const costKey = JSON.stringify({ ...f, qty: '' })
  const lastKey = useRef(costKey)
  useEffect(() => {
    if (!marks) return
    const changed = lastKey.current !== costKey
    lastKey.current = costKey
    if (changed || price == null) setPrice(marks.host ?? range.lo)
  }, [costKey, marks]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    try {
      localStorage.setItem(KEY, JSON.stringify({ fields: f, price, endings, seller }))
    } catch {
      /* private mode or full storage: the tab still works, it just forgets */
    }
  }, [f, price, endings, seller])

  function setPrice(p: number) {
    const v = Math.max(0.01, +p.toFixed(2))
    setPriceState(v)
    if (!typing.current) setPriceText(v.toFixed(2))
  }
  const set = <K extends keyof Fields>(k: K, v: Fields[K]) => setF((old) => ({ ...old, [k]: v }))

  const p = price ?? 0
  const x = (v: number) => Math.min(1, Math.max(0, (v - range.lo) / (range.hi - range.lo)))
  const lanes = useRef<HTMLDivElement>(null)
  const dragging = useRef<number | null>(null)
  const priceAt = (clientX: number) => {
    const r = lanes.current?.getBoundingClientRect()
    if (!r || r.width <= 0) return
    const f = Math.min(1, Math.max(0, (clientX - r.left) / r.width))
    const raw = range.lo + f * (range.hi - range.lo)
    setPrice(endings ? nearestEnding(raw) : raw)
  }
  const ready = !!costs && !!marks && price != null

  // Phone: the price and the answer first, the costs below them, because during
  // a stream the slider is what gets touched. iPad and wider: costs on the left,
  // price and answer on the right, all in one view.
  return (
    <div
      // Brien, 2 Dec 2026: the page slid left and right under a finger press. Only vertical
      // pan and pinch zoom start from this tab; the price lanes take the sideways drag.
      style={{ touchAction: 'pan-y pinch-zoom', overscrollBehaviorX: 'none' }}
      className="flex flex-col gap-3 pb-2 overflow-x-clip md:grid md:grid-cols-[minmax(0,320px)_minmax(0,1fr)] md:items-start"
    >
      <div className="order-3 min-w-0 md:col-start-1 md:row-start-1 md:row-span-4">
        <CostCard f={f} set={set} costs={costs} qty={qty} />
      </div>

        <section className="order-1 min-w-0 md:col-start-2 md:row-start-1 bg-raised border border-line2 rounded-xl p-3 space-y-3" aria-label="Selling price">
          <div className="flex items-end justify-between gap-3">
            <label className="min-w-0 flex-1">
              <span className="block text-xs font-semibold tracking-wide text-muted uppercase">Selling price</span>
              <span className="flex items-baseline gap-1.5 min-w-0">
                <span className="text-xl font-semibold text-faint">S$</span>
                <input
                  value={priceText}
                  inputMode="decimal"
                  aria-label="Selling price in S$"
                  disabled={!ready}
                  onFocus={() => (typing.current = true)}
                  onBlur={() => {
                    typing.current = false
                    if (price != null) setPriceText(price.toFixed(2))
                  }}
                  onChange={(e) => {
                    setPriceText(e.target.value)
                    const v = num(e.target.value)
                    if (v && v > 0) setPriceState(+v.toFixed(2))
                  }}
                  // Inline size: the app's base rule sets every input to 16px
                  // (iOS zoom guard) and, being unlayered, beats a utility class.
                  style={{ fontSize: 40, lineHeight: 1.15 }}
                  className="min-w-0 w-full bg-transparent font-bold tabular-nums text-fg outline-none border-b-2 border-transparent focus:border-accent disabled:text-ghost"
                />
              </span>
              {costs && (
                <span className="block text-xs text-faint md:hidden">
                  Cost to cover {money(costs.total)}{f.freeDelivery ? ', free delivery' : ''}: change it below
                </span>
              )}
            </label>
            <div className="flex gap-2 shrink-0">
              <button
                type="button"
                aria-label="Lower the price one step"
                disabled={!ready || p <= 0.88}
                onClick={() => setPrice(endings ? stepEnding(p, -1) : Math.max(0.01, p - (p < 100 ? 0.5 : 5)))}
                className="h-11 w-11 rounded-lg border border-line bg-sunken text-fg text-xl font-semibold disabled:opacity-40"
              >
                −
              </button>
              <button
                type="button"
                aria-label="Raise the price one step"
                disabled={!ready}
                onClick={() => setPrice(endings ? stepEnding(p, 1) : p + (p < 100 ? 0.5 : 5))}
                className="h-11 w-11 rounded-lg border border-line bg-sunken text-fg text-xl font-semibold disabled:opacity-40"
              >
                +
              </button>
            </div>
          </div>

          {ready && marks ? (
            <>
              <div
                ref={lanes}
                // Touch anywhere on the lanes (and 12px above and below): the price jumps there and
                // follows the finger. On iPhone the hidden range only moved when the finger landed on
                // its invisible thumb, so touch goes through pointer events; the range stays for keys.
                style={{ touchAction: 'pan-y' }}
                className="relative select-none py-3 -mb-3 cursor-ew-resize"
                onPointerDown={(e) => {
                  if (e.button > 0) return
                  e.currentTarget.setPointerCapture(e.pointerId)
                  dragging.current = e.pointerId
                  priceAt(e.clientX)
                }}
                onPointerMove={(e) => {
                  if (dragging.current === e.pointerId) priceAt(e.clientX)
                }}
                onPointerUp={(e) => {
                  if (dragging.current === e.pointerId) dragging.current = null
                }}
                onPointerCancel={() => (dragging.current = null)}
              >
                <Lane label="We host" even={marks.hostEven} target={marks.host} x={x} at={x(p)} net={netProfit(p, costs!.total, false)} tone="host" />
                <div className="h-1.5" />
                <Lane label="Affiliate" even={marks.affEven} target={marks.aff} x={x} at={x(p)} net={netProfit(p, costs!.total, true)} tone="aff" />
                <div className="pointer-events-none absolute top-1 bottom-1 w-0" style={{ left: `${x(p) * 100}%` }} aria-hidden="true">
                  <div className="absolute -left-[1.5px] top-0 bottom-0 w-[3px] rounded bg-fg" />
                  <div className="absolute -left-[14px] -top-3.5 h-7 w-7 rounded-full bg-fg border-4 border-accent shadow-lg" />
                </div>
                <input
                  type="range"
                  min={0}
                  max={1000}
                  step={1}
                  value={Math.round(x(p) * 1000)}
                  aria-label="Selling price slider"
                  aria-valuetext={money(p)}
                  onChange={(e) => {
                    const raw = range.lo + (+e.target.value / 1000) * (range.hi - range.lo)
                    setPrice(endings ? nearestEnding(raw) : raw)
                  }}
                  onKeyDown={(e) => {
                    const d = e.key === 'ArrowRight' || e.key === 'ArrowUp' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? -1 : 0
                    if (!d) return
                    e.preventDefault()
                    setPrice(endings ? stepEnding(p, d as 1 | -1) : Math.max(0.01, p + d * (p < 100 ? 0.5 : 5)))
                  }}
                  className="pointer-events-none absolute inset-0 w-full h-full opacity-0"
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-faint">
                  <Key className="bg-zone-loss">Loss</Key>
                  <Key className="bg-zone-thin">Under target</Key>
                  <Key className="bg-zone-good">{targetText()}</Key>
                </div>
                <Switch
                  on={endings}
                  label="Price endings …8 / .88"
                  onToggle={() => {
                    const on = !endings
                    setEndings(on)
                    if (on && price != null) setPrice(nearestEnding(price))
                  }}
                />
              </div>

              {/* Brien, 2 Dec 2026: two rows, two columns. Row 1 we host, row 2 affiliate;
                  left break-even, right the target price. A missing price keeps its cell. */}
              <div className="grid grid-cols-2 gap-2">
                {(
                  [
                    ['Host · break-even', marks.hostEven, 'text-bad border-bad-line'],
                    [`Host · ${marks.host == null ? 'target' : `${Math.round(targetFor(marks.host) * 100)}% net profit`}`, marks.host, 'text-host border-host'],
                    ['Affiliate · break-even', marks.affEven, 'text-bad border-bad-line'],
                    [`Affiliate · ${marks.aff == null ? 'target' : `${Math.round(targetFor(marks.aff) * 100)}% net profit`}`, marks.aff, 'text-aff border-aff'],
                  ] as const
                ).map(([label, v, tone]) => (
                  <button
                    key={label}
                    type="button"
                    disabled={v == null}
                    aria-pressed={v != null && Math.abs(p - v) < 0.005}
                    onClick={() => v != null && setPrice(v)}
                    className={`min-w-0 min-h-11 px-3 py-1.5 rounded-lg border bg-sunken text-left tabular-nums ${tone} aria-pressed:bg-chip2 disabled:opacity-40`}
                  >
                    <span className="block truncate text-[11px] font-semibold">{label}</span>
                    <span className="block text-base font-bold">{v == null ? 'n/a' : short(v)}</span>
                  </button>
                ))}
              </div>
            </>
          ) : (
            <p className="text-sm text-faint py-2">Type a supplier cost and a CBM (or carton size) to see prices.</p>
          )}
        </section>

        {ready && marks && (
          <>
            <div className="order-2 min-w-0 md:col-start-2 md:row-start-2 grid grid-cols-2 gap-2">
              <Result title="If we host" tone="host" price={p} cost={costs!.total} affiliate={false} target={marks.host} qty={qty} />
              <Result title="Affiliate sells" tone="aff" price={p} cost={costs!.total} affiliate target={marks.aff} qty={qty} />
            </div>
            <div className="order-4 min-w-0 md:col-start-2 md:row-start-3">
              <Breakdown price={p} input={input} costs={costs!} agentFee={f.sourcingAgent} seller={seller} onSeller={setSeller} />
            </div>
          </>
        )}

        {/* Rates follow the sheet's Settings tab (19 Dec 2026); the "how" text sits in main's fold (#11). */}
        <div className="order-5 md:col-start-2 min-w-0 space-y-0">
          <div className="px-1">
            <RatesLine rs={rs} />
          </div>
          <HowWorked>
            Same maths as the QUICK PRICE tab of the India Livestream Profit Calculator sheet. Commission {pctText(RATES.commission)},
            LIVE Xtra {pctText(RATES.liveXtra)}, transaction {pctText(RATES.transaction)}, BXP cashback {pctText(RATES.cashback)} (cap
            S${RATES.cashbackCap}), affiliate {pctText(RATES.affiliate)}, output GST {pctText(RATES.gst)}. Typed figures stay on this
            device.
          </HowWorked>
        </div>
    </div>
  )
}

const pctText = (x: number) => `${+(x * 100).toFixed(3)}%`
/** "Target: 35% net", or both figures when the sheet's two minimum margins differ. */
const targetText = () =>
  RATES.target === RATES.targetLow
    ? `Target: ${pctText(RATES.target)} net profit`
    : `Target: ${pctText(RATES.target)} net profit (${pctText(RATES.targetLow)} under S$100)`

function sgtTime(iso: string | null): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return d.toLocaleString('en-SG', { timeZone: 'Asia/Singapore', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false })
}

/**
 * Where this tab's rates came from (owner decision, 19 Dec 2026: the sheet is
 * the master). A chip when they are not the sheet's own current figures, so a
 * price worked out on built-in or held-over rates says so.
 */
export function RatesLine({ rs }: { rs: RatesState }) {
  const when = sgtTime(rs.asOf)
  const chip =
    rs.source === 'builtin'
      ? 'Built-in rates: sheet not reached'
      : rs.source === 'default'
        ? 'Some rates built-in'
        : rs.source === 'cache'
          ? 'Some rates held over'
          : rs.source === 'stored'
            ? 'Saved copy, refreshing'
            : ''
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 min-w-0 text-[11px] text-muted" aria-label="Rates source" data-rates-source={rs.source}>
      <span className="min-w-0 truncate">
        Rates from the Profit Calculator sheet{when ? ` · updated ${when}` : ''}
      </span>
      {chip && (
        <span
          className="shrink-0 rounded-full border border-warn-line bg-warn-tint text-warn px-2 py-0.5 font-semibold"
          title={rs.warnings.join('\n') || undefined}
        >
          {chip}
        </span>
      )}
    </div>
  )
}

function CostCard({
  f,
  set,
  costs,
  qty,
}: {
  f: Fields
  set: <K extends keyof Fields>(k: K, v: Fields[K]) => void
  costs: Costs | null
  qty: number
}) {
  const cartonFilled = !!(num(f.l) && num(f.w) && num(f.h))
  return (
    <section className="bg-raised border border-line2 rounded-xl p-3 space-y-3" aria-label="What it costs">
      <p className="text-xs font-semibold tracking-wide text-muted uppercase">What it costs · per unit</p>
      {/* Brien, 14 Dec 2026: "Currency for the supplier cost can go up to the same row as the supplier cost". */}
      <div className="grid grid-cols-[minmax(0,1fr)_auto] md:grid-cols-1 items-end gap-2">
        <Field label="Supplier cost">
          <ClearInput value={f.cost} inputMode="decimal" onValue={(v) => set('cost', v)} label="Supplier cost per unit" />
        </Field>
        <Segmented label="Currency" fit value={f.currency} options={[['USD', 'USD'], ['SGD', 'SGD'], ['CNY', 'CNY']]} onPick={(v) => set('currency', v as Fields['currency'])} />
      </div>
      <Switch
        on={f.sourcingAgent}
        label={f.sourcingAgent ? `${pctText(RATES.agent)} agent fee: on, a sourcing agent found this` : `${pctText(RATES.agent)} agent fee: off, no sourcing agent`}
        onToggle={() => set('sourcingAgent', !f.sourcingAgent)}
      />
      <div className="grid grid-cols-2 gap-2">
        <Field label="CBM" suffix="m³">
          <ClearInput value={f.cbm} inputMode="decimal" onValue={(v) => set('cbm', v)} label="CBM per unit" suffix />
        </Field>
        <Field label="Weight" suffix="kg">
          <ClearInput value={f.kg} inputMode="decimal" onValue={(v) => set('kg', v)} label="Weight per unit in kg" suffix />
        </Field>
      </div>
      <Segmented
        label="Delivery"
        value={f.delivery}
        options={[['jnt', 'J&T parcel'], ['bulky', 'Bulky furniture']]}
        onPick={(v) => set('delivery', v as Fields['delivery'])}
      />
      <Switch
        on={f.freeDelivery}
        label={f.freeDelivery ? 'Free delivery: we pay no delivery fee' : 'Free delivery (we pay no delivery fee)'}
        onToggle={() => set('freeDelivery', !f.freeDelivery)}
      />
      <Field label="Quantity in the lot" suffix="pcs">
        <ClearInput value={f.qty} inputMode="numeric" onValue={(v) => set('qty', v)} label="Quantity in the lot" suffix />
      </Field>

      <details className="border-t border-dashed border-line pt-2" open={cartonFilled || !!f.freight || !!f.deliveryFee}>
        <summary className="min-h-11 flex items-center justify-between cursor-pointer text-sm text-fg2 list-none">
          Carton size and overrides
          <span className="text-faint text-xs">{cartonFilled ? 'carton in use' : 'optional'}</span>
        </summary>
        <div className="space-y-2 pt-1">
          <span className="block text-xs text-muted">Carton L × W × H (cm), replaces the CBM when all three are filled</span>
          <div className="grid grid-cols-3 gap-2">
            {(['l', 'w', 'h'] as const).map((k) => (
              <ClearInput
                key={k}
                value={f[k]}
                inputMode="decimal"
                placeholder={k.toUpperCase()}
                label={`Carton ${k === 'l' ? 'length' : k === 'w' ? 'width' : 'height'} in cm`}
                onValue={(v) => set(k, v)}
              />
            ))}
          </div>
          {costs?.fromCarton && <p className="text-xs text-ok">= {costs.cbm.toFixed(3)} CBM, used instead of the CBM box</p>}
          <div className="grid grid-cols-2 gap-2">
            <Field label="Sea freight S$">
              <ClearInput value={f.freight} inputMode="decimal" placeholder="standard" onValue={(v) => set('freight', v)} label="Sea freight per unit in S$" />
            </Field>
            <Field label="Delivery S$">
              <ClearInput value={f.deliveryFee} inputMode="decimal" placeholder="standard" onValue={(v) => set('deliveryFee', v)} label="Delivery per unit in S$" />
            </Field>
          </div>
        </div>
      </details>

      <div className="border-t border-line pt-2 text-sm">
        <Row
          label={`${f.sourcingAgent ? `Cost + ${pctText(RATES.agent)} agent` : 'Supplier cost'}${f.currency === 'USD' ? ` · US$1 = S$${RATES.fx}` : f.currency === 'CNY' ? ` · S$1 = CN¥${RATES.cnyPerSgd}` : ''}`}
          value={costs ? money(costs.base) : '-'}
        />
        <Row label="Sea freight" value={costs ? money(costs.freight) : '-'} />
        <Row label={f.freeDelivery ? 'Delivery we pay (free delivery)' : 'Delivery we pay'} value={costs ? money(costs.delivery) : '-'} />
        <div className="flex items-baseline justify-between gap-2 pt-2">
          <span className="text-xs font-semibold tracking-wide text-muted uppercase">Cost to cover</span>
          <span className="text-2xl font-bold tabular-nums text-fg">{costs ? money(costs.total) : '-'}</span>
        </div>
        {costs && <p className="text-right text-xs text-faint tabular-nums">{money(costs.total * qty, 0)} for {qty.toLocaleString('en-SG')} pcs</p>}
      </div>
    </section>
  )
}

function Key({ className, children }: { className: string; children: React.ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <span className={`h-2.5 w-2.5 rounded-sm ${className}`} />
      {children}
    </span>
  )
}

/** One seller's lane: red to break-even, amber to the target price, green beyond; the profit at the price rides on it. */
function Lane({
  label,
  even,
  target,
  x,
  at,
  net,
  tone,
}: {
  label: string
  even: number | null
  target: number | null
  x: (v: number) => number
  at: number
  net: number
  tone: 'host' | 'aff'
}) {
  const a = even == null ? 100 : x(even) * 100
  const b = target == null ? 100 : x(target) * 100
  return (
    <div className="relative h-9 rounded-lg overflow-hidden bg-sunken">
      <div className="absolute inset-y-0 left-0 bg-zone-loss" style={{ width: `${a}%` }} />
      <div className="absolute inset-y-0 bg-zone-thin" style={{ left: `${a}%`, width: `${Math.max(0, b - a)}%` }} />
      <div className="absolute inset-y-0 right-0 bg-zone-good" style={{ left: `${b}%` }} />
      <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-[10px] font-bold tracking-widest uppercase text-white">{label}</span>
      <span
        className={`absolute top-1/2 rounded-md bg-ink px-1.5 py-0.5 text-xs font-bold tabular-nums whitespace-nowrap ${
          net < 0 ? 'text-bad' : tone === 'host' ? 'text-host' : 'text-aff'
        }`}
        style={{ left: `${at * 100}%`, transform: at > 0.75 ? 'translate(calc(-100% - 14px), -50%)' : 'translate(14px, -50%)' }}
      >
        {money(net)}
      </span>
    </div>
  )
}

const VERDICT: Record<Verdict, [string, string]> = {
  ok: ['OK to sell', 'bg-ok-tint text-ok'],
  thin: ['Under target', 'bg-warn-tint text-warn'],
  loss: ['Loss', 'bg-bad-tint text-bad'],
}

function Result({
  title,
  tone,
  price,
  cost,
  affiliate,
  target,
  qty,
}: {
  title: string
  tone: 'host' | 'aff'
  price: number
  cost: number
  affiliate: boolean
  target: number | null
  qty: number
}) {
  const net = netProfit(price, cost, affiliate)
  const v = verdict(price, net)
  const [word, chip] = VERDICT[v]
  const vs = target == null ? '' : Math.abs(price - target) < 0.005 ? 'at the target price' : `${price > target ? '+' : ''}${Math.round((price / target - 1) * 100)}% vs target price`
  return (
    <section className={`min-w-0 rounded-xl border bg-raised p-3 ${tone === 'host' ? 'border-host' : 'border-aff'}`} aria-label={title}>
      <p className={`text-[11px] font-bold tracking-wider uppercase truncate ${tone === 'host' ? 'text-host' : 'text-aff'}`}>{title}</p>
      <div className="mt-1.5 flex items-center gap-2">
        <MarginRing margin={net / price} target={targetFor(price)} tone={net < 0 ? 'bad' : tone} />
        <div className="min-w-0">
          <p className={`text-base min-[380px]:text-lg sm:text-2xl font-bold tabular-nums truncate ${net < 0 ? 'text-bad' : 'text-fg'}`}>{money(net)}</p>
          <p className="text-xs text-faint truncate">net profit / unit</p>
        </div>
      </div>
      <span className={`mt-2 inline-block whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold ${chip}`}>{word}</span>
      <div className="mt-2 border-t border-hair pt-2 text-xs text-muted space-y-0.5">
        <p className="flex justify-between gap-2"><span className="truncate">Lot of {qty.toLocaleString('en-SG')}</span><span className={`tabular-nums ${net < 0 ? 'text-bad' : 'text-fg'}`}>{money(net * qty, 0)}</span></p>
        <p className="flex justify-between gap-2"><span className="truncate">Target price</span><span className="tabular-nums text-fg">{target == null ? 'not possible' : money(target)}</span></p>
        {vs && <p className="truncate text-faint">{vs}</p>}
      </div>
    </section>
  )
}

function Breakdown({
  price,
  input,
  costs,
  agentFee,
  seller,
  onSeller,
}: {
  price: number
  input: CostInput
  costs: Costs
  agentFee: boolean
  seller: 'host' | 'aff'
  onSeller: (s: 'host' | 'aff') => void
}) {
  const aff = seller === 'aff'
  const parts: [string, number, string][] = [
    [`Output GST ${pctText(RATES.gst)}`, price - price / (1 + RATES.gst), 'var(--c-pf-gst)'],
    ['TikTok fees', price * (RATES.commission + RATES.liveXtra + RATES.transaction) + Math.min(price * RATES.cashback, RATES.cashbackCap), 'var(--c-pf-fees)'],
    ...(aff ? ([[`Affiliate ${pctText(RATES.affiliate)}`, price * RATES.affiliate, 'var(--c-pf-aff)']] as [string, number, string][]) : []),
    [agentFee ? 'Cost, agent and freight' : 'Cost and freight', costs.base + costs.freight, 'var(--c-pf-cost)'],
    ['Delivery', costs.delivery, 'var(--c-pf-del)'],
  ]
  const net = netProfit(price, costs.total, aff)
  const whole = Math.max(price, parts.reduce((s, x) => s + x[1], 0))
  return (
    <section className="bg-raised border border-line2 rounded-xl p-3 space-y-2" aria-label="Where every dollar goes">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="min-w-0 text-xs font-semibold tracking-wide text-muted uppercase">Where the money goes</p>
        <div className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-sunken border border-line2 shrink-0" role="group" aria-label="Seller">
          {(
            [
              ['host', 'We host'],
              ['aff', 'Affiliate'],
            ] as const
          ).map(([v, text]) => (
            <button
              key={v}
              type="button"
              aria-pressed={seller === v}
              onClick={() => onSeller(v)}
              className={`min-h-9 px-2.5 rounded-lg text-xs ${seller === v ? 'bg-raised text-fg font-semibold border border-line' : 'text-faint'}`}
            >
              {text}
            </button>
          ))}
        </div>
      </div>
      <div className="flex h-3 gap-0.5 overflow-hidden rounded-full bg-sunken" aria-hidden="true">
        {parts.map(([label, v, colour]) => (
          <div key={label} style={{ width: `${(v / whole) * 100}%`, background: colour }} />
        ))}
        {net > 0 && <div style={{ width: `${(net / whole) * 100}%`, background: 'var(--c-pf-net)' }} />}
      </div>
      <BreakdownDetails b={sgBreakdown(price, input, costs, aff)} money={money} />
    </section>
  )
}
