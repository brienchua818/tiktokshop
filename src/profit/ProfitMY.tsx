import { useMemo, useState } from 'react'
import {
  BULKY_KG,
  MY_RATES,
  ZONES,
  myBreakdown,
  myCosts,
  myListPrice,
  type MyCurrency,
  type MyInput,
  type Zone,
} from './calc-my'
import { ClearInput, Field, Row, Segmented, Switch } from './ui'

/**
 * Sinaran Kayangan: TikTok Shop Malaysia profit for one painting, in ringgit.
 *
 * Brien, 12 Dec 2026, on his Malaysia side business: J&T Malaysia rates,
 * TikTok Malaysia commission for wall art, 5 kg as the default weight because
 * the paintings are big but under 5 kg packed. Worked out on the phone only;
 * typed figures stay on this device.
 */

const KEY = 'tikshop.profit.my'

type Fields = {
  cost: string
  currency: MyCurrency
  agentFee: boolean
  rate: string
  kg: string
  l: string
  w: string
  h: string
  zone: Zone
  freeShipping: boolean
  shipping: string
  freight: string
  packing: string
  bxp: boolean
}

const START: Fields = {
  cost: '',
  currency: 'CNY',
  agentFee: true,
  rate: String(MY_RATES.myrPerSgd),
  kg: '5',
  l: '',
  w: '',
  h: '',
  zone: 'west',
  freeShipping: false,
  shipping: '',
  freight: '',
  packing: '',
  bxp: false,
}

type Saved = { fields: Fields; price: number | null }

function load(): Saved {
  try {
    const raw = localStorage.getItem(KEY)
    if (!raw) return { fields: START, price: null }
    const s = JSON.parse(raw) as Partial<Saved>
    const f = { ...START, ...(s.fields ?? {}) }
    if (!['CNY', 'USD', 'SGD', 'MYR'].includes(f.currency)) f.currency = START.currency
    if (!ZONES.some(([z]) => z === f.zone)) f.zone = START.zone
    return { fields: f, price: typeof s.price === 'number' && s.price > 0 ? s.price : null }
  } catch {
    return { fields: START, price: null }
  }
}

const num = (s: string): number | null => {
  const v = parseFloat(s)
  return Number.isFinite(v) ? v : null
}
const rm = (v: number, dp = 2) =>
  (v < 0 ? '-RM' : 'RM') + Math.abs(v).toLocaleString('en-MY', { minimumFractionDigits: dp, maximumFractionDigits: dp })
const pct = (v: number) => `${(v * 100).toFixed(1)}%`

export default function ProfitMY() {
  const saved = useMemo(load, [])
  const [f, setF] = useState<Fields>(saved.fields)
  const [price, setPriceState] = useState<number | null>(saved.price)
  const [priceText, setPriceText] = useState(saved.price != null ? String(saved.price) : '')

  const set = <K extends keyof Fields>(k: K, v: Fields[K]) =>
    setF((old) => {
      const next = { ...old, [k]: v }
      // A new painting (or new costs) starts again at its 35% we-host price.
      setPriceState(null)
      setPriceText('')
      save(next, null)
      return next
    })
  function save(fields: Fields, p: number | null) {
    try {
      localStorage.setItem(KEY, JSON.stringify({ fields, price: p }))
    } catch {
      /* private mode: the calculator still works, it just forgets */
    }
  }
  function setPrice(p: number) {
    const v = Math.max(1, Math.round(p))
    setPriceState(v)
    setPriceText(String(v))
    save(f, v)
  }

  const input: MyInput = {
    cost: num(f.cost),
    currency: f.currency,
    agentFee: f.agentFee,
    myrPerSgd: num(f.rate) ?? 0,
    kg: num(f.kg),
    dims: [num(f.l), num(f.w), num(f.h)],
    zone: f.zone,
    freeShipping: f.freeShipping,
    shippingOverride: num(f.shipping),
    freightOverride: num(f.freight),
    packing: num(f.packing),
    bxp: f.bxp,
  }
  const costs = myCosts(input)
  const marks = costs && {
    hostEven: myListPrice(costs, 0, f.bxp, false),
    host: myListPrice(costs, MY_RATES.target, f.bxp, false),
    affEven: myListPrice(costs, 0, f.bxp, true),
    aff: myListPrice(costs, MY_RATES.target, f.bxp, true),
  }
  const p = price ?? marks?.host ?? null

  return (
    <div className="flex flex-col gap-3 pb-2 md:grid md:grid-cols-[minmax(0,320px)_minmax(0,1fr)] md:items-start">
      <section className="order-1 min-w-0 md:col-start-2 md:row-start-1 bg-raised border border-line2 rounded-xl p-3 space-y-3" aria-label="Selling price in ringgit">
        <div className="flex items-end justify-between gap-3">
          <label className="min-w-0 flex-1">
            <span className="block text-xs font-semibold tracking-wide text-muted uppercase">Selling price · TikTok Shop MY</span>
            <span className="flex items-baseline gap-1.5 min-w-0">
              <span className="text-xl font-semibold text-faint">RM</span>
              <input
                value={price == null && p != null ? String(p) : priceText}
                inputMode="numeric"
                aria-label="Selling price in RM"
                disabled={!costs}
                onChange={(e) => {
                  setPriceText(e.target.value)
                  const v = num(e.target.value)
                  if (v && v > 0) {
                    setPriceState(v)
                    save(f, v)
                  }
                }}
                style={{ fontSize: 40, lineHeight: 1.15 }}
                className="min-w-0 w-full bg-transparent font-bold tabular-nums text-fg outline-none border-b-2 border-transparent focus:border-accent disabled:text-ghost"
              />
            </span>
          </label>
          <div className="flex gap-2 shrink-0">
            <button
              type="button"
              aria-label="Lower the price by RM1"
              disabled={p == null || p <= 1}
              onClick={() => p != null && setPrice(p - 1)}
              className="h-11 w-11 rounded-lg border border-line bg-sunken text-fg text-xl font-semibold disabled:opacity-40"
            >
              −
            </button>
            <button
              type="button"
              aria-label="Raise the price by RM1"
              disabled={p == null}
              onClick={() => p != null && setPrice(p + 1)}
              className="h-11 w-11 rounded-lg border border-line bg-sunken text-fg text-xl font-semibold disabled:opacity-40"
            >
              +
            </button>
          </div>
        </div>
        {marks ? (
          <div className="grid grid-cols-2 gap-2">
            {(
              [
                ['Host · break-even', marks.hostEven, 'text-bad border-bad-line'],
                ['Host · 35% net', marks.host, 'text-host border-host'],
                ['Affiliate · break-even', marks.affEven, 'text-bad border-bad-line'],
                ['Affiliate · 35% net', marks.aff, 'text-aff border-aff'],
              ] as const
            ).map(([label, v, tone]) => (
              <button
                key={label}
                type="button"
                disabled={v == null}
                aria-pressed={v != null && p === v}
                onClick={() => v != null && setPrice(v)}
                className={`min-w-0 min-h-11 px-3 py-1.5 rounded-lg border bg-sunken text-left tabular-nums ${tone} aria-pressed:bg-chip2 disabled:opacity-40`}
              >
                <span className="block truncate text-[11px] font-semibold">{label}</span>
                <span className="block text-base font-bold">{v == null ? 'n/a' : rm(v, 0)}</span>
              </button>
            ))}
          </div>
        ) : (
          <p className="text-sm text-faint py-2">Type the supplier cost of the painting to see prices.</p>
        )}
      </section>

      {costs && p != null && (
        <>
          <div className="order-2 min-w-0 md:col-start-2 md:row-start-2 grid grid-cols-2 gap-2">
            <MyResult title="If we host" tone="host" price={p} affiliate={false} costs={costs} bxp={f.bxp} />
            <MyResult title="Affiliate sells" tone="aff" price={p} affiliate costs={costs} bxp={f.bxp} />
          </div>
          <MyBreakdownCard price={p} costs={costs} bxp={f.bxp} />
        </>
      )}

      <div className="order-3 min-w-0 md:col-start-1 md:row-start-1 md:row-span-4">
        <section className="bg-raised border border-line2 rounded-xl p-3 space-y-3" aria-label="What one painting costs">
          <p className="text-xs font-semibold tracking-wide text-muted uppercase">What one painting costs</p>
          <Field label="Supplier cost" suffix={f.currency}>
            <ClearInput value={f.cost} inputMode="decimal" onValue={(v) => set('cost', v)} label="Supplier cost per painting" suffix />
          </Field>
          <Segmented
            label="Currency"
            value={f.currency}
            options={[['CNY', 'CNY'], ['USD', 'USD'], ['SGD', 'SGD'], ['MYR', 'MYR']]}
            onPick={(v) => set('currency', v as MyCurrency)}
          />
          <Switch
            on={f.agentFee}
            label={f.agentFee ? '5% agent fee: added to the supplier cost' : '5% agent fee: off, no agent on this buy'}
            onToggle={() => set('agentFee', !f.agentFee)}
          />
          <Field label="RM per S$1" suffix="RM">
            <ClearInput value={f.rate} inputMode="decimal" onValue={(v) => set('rate', v)} label="Ringgit per Singapore dollar" suffix />
          </Field>
          <Field label="Packed weight" suffix="kg">
            <ClearInput value={f.kg} inputMode="decimal" onValue={(v) => set('kg', v)} label="Packed weight in kg" suffix />
          </Field>
          <span className="block text-xs text-muted">Parcel L × W × H (cm): for the size check and sea freight</span>
          <div className="grid grid-cols-3 gap-2">
            {(['l', 'w', 'h'] as const).map((k) => (
              <ClearInput
                key={k}
                value={f[k]}
                inputMode="decimal"
                placeholder={k.toUpperCase()}
                label={`Parcel ${k === 'l' ? 'length' : k === 'w' ? 'width' : 'height'} in cm`}
                onValue={(v) => set(k, v)}
              />
            ))}
          </div>
          {costs?.volumetric != null && costs.volumetric > (num(f.kg) ?? 0) && (
            <p className="text-xs text-warn">
              Size weight {costs.volumetric.toFixed(1)} kg is more than the scale weight, so shipping is charged on {costs.kg.toFixed(1)} kg.
            </p>
          )}
          {costs?.bulky && <p className="text-xs text-bad">Over {BULKY_KG} kg: TikTok's bulky rate card applies, which this does not price.</p>}
          <Segmented label="Ship to" value={f.zone} options={ZONES.map(([z, t]) => [z, t])} onPick={(v) => set('zone', v as Zone)} />
          <Switch
            on={f.freeShipping}
            label={f.freeShipping ? 'Free shipping: we pay the shipping fee' : 'Buyer pays shipping (we pay the 6% SST on it)'}
            onToggle={() => set('freeShipping', !f.freeShipping)}
          />
          <Switch
            on={f.bxp}
            label={f.bxp ? 'Bonus Extra Programme: on (11.34% + 4.86%)' : 'Bonus Extra Programme: off (14.04%)'}
            onToggle={() => set('bxp', !f.bxp)}
          />
          <div className="grid grid-cols-3 gap-2">
            <Field label="Shipping RM">
              <ClearInput value={f.shipping} inputMode="decimal" placeholder="J&T" onValue={(v) => set('shipping', v)} label="Shipping fee in RM before SST" />
            </Field>
            <Field label="Freight RM">
              <ClearInput value={f.freight} inputMode="decimal" placeholder="by size" onValue={(v) => set('freight', v)} label="Sea freight per painting in RM" />
            </Field>
            <Field label="Packing RM">
              <ClearInput value={f.packing} inputMode="decimal" placeholder="0" onValue={(v) => set('packing', v)} label="Packing or 3PL fee per order in RM" />
            </Field>
          </div>
          <div className="border-t border-line pt-2 text-sm">
            <Row label={f.agentFee ? 'Cost + 5% agent' : 'Cost, no agent fee'} value={costs ? rm(costs.base) : '-'} />
            <Row label="Sea freight" value={costs ? rm(costs.freight) : '-'} />
            <Row label="Packing / 3PL" value={costs ? rm(costs.packing) : '-'} />
            <Row
              label={`Shipping ${costs?.estimatedShipping ? '(J&T estimate) ' : ''}${costs ? rm(costs.shippingFee) : ''} on ${costs ? costs.kg.toFixed(1) : '-'} kg`}
              value={costs ? `we pay ${rm(costs.sellerShipping)}` : '-'}
            />
            <Row label="Platform support fee" value={rm(MY_RATES.platformFee)} />
          </div>
        </section>
      </div>

      <p className="order-5 md:col-start-2 text-[11px] text-faint px-1">
        TikTok Shop MY fees, SST included, read 12 Dec 2026: commission 14.04% (Home Decor, the nearest category to wall art;
        11.34% with the Bonus Extra Programme plus its 4.86% fee), transaction 3.78% (on price plus buyer-paid shipping), platform
        support fee RM0.54 an order, 6% SST on shipping. Shipping is J&T's public counter price, not TikTok's own rate card, so
        treat it as an estimate until it is checked against Seller Center. Affiliate 17% and sea freight are carried over from
        the Singapore tab. Prices round up to the next ringgit. Typed figures stay on this device.
      </p>
    </div>
  )
}

const VERDICT = {
  ok: ['OK to sell', 'bg-ok-tint text-ok'],
  thin: ['Under target', 'bg-warn-tint text-warn'],
  loss: ['Loss', 'bg-bad-tint text-bad'],
} as const

function MyResult({
  title,
  tone,
  price,
  affiliate,
  costs,
  bxp,
}: {
  title: string
  tone: 'host' | 'aff'
  price: number
  affiliate: boolean
  costs: NonNullable<ReturnType<typeof myCosts>>
  bxp: boolean
}) {
  const net = myBreakdown(price, costs, bxp, affiliate).net
  const margin = net / price
  const [word, chip] = VERDICT[net < 0 ? 'loss' : margin + 1e-9 < MY_RATES.target ? 'thin' : 'ok']
  return (
    <section className={`min-w-0 rounded-xl border bg-raised p-3 ${tone === 'host' ? 'border-host' : 'border-aff'}`} aria-label={title}>
      <p className={`text-[11px] font-bold tracking-wider uppercase truncate ${tone === 'host' ? 'text-host' : 'text-aff'}`}>{title}</p>
      <p className={`mt-1 text-lg sm:text-2xl font-bold tabular-nums truncate ${net < 0 ? 'text-bad' : 'text-fg'}`}>{rm(net)}</p>
      <p className="text-xs text-faint truncate">net per painting · {pct(margin)}</p>
      <span className={`mt-2 inline-block whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold ${chip}`}>{word}</span>
    </section>
  )
}

function MyBreakdownCard({ price, costs, bxp }: { price: number; costs: NonNullable<ReturnType<typeof myCosts>>; bxp: boolean }) {
  const b = myBreakdown(price, costs, bxp, false)
  const aff = myBreakdown(price, costs, bxp, true)
  return (
    <section className="order-4 min-w-0 md:col-start-2 md:row-start-3 bg-raised border border-line2 rounded-xl p-3 text-sm" aria-label="Where the ringgit goes">
      <p className="text-xs font-semibold tracking-wide text-muted uppercase mb-1">Where the ringgit goes · we host</p>
      <Row label="Selling price" value={rm(price)} />
      <Row label={`Commission ${bxp ? '11.34%' : '14.04%'}`} value={rm(-b.commission)} />
      {bxp && <Row label="Bonus Extra Programme 4.86%" value={rm(-b.bxp)} />}
      <Row label="Transaction 3.78%" value={rm(-b.transaction)} />
      <Row label="Platform support fee" value={rm(-b.platform)} />
      <Row label="Shipping we pay" value={rm(-costs.sellerShipping)} />
      <Row label="Painting, freight, packing" value={rm(-(costs.base + costs.freight + costs.packing))} />
      <Row label="Net profit" value={rm(b.net)} />
      <Row label="Affiliate 17% (if an affiliate sells)" value={rm(-aff.affiliate)} />
    </section>
  )
}
