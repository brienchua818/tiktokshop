import { useMemo, useState } from 'react'
import {
  BULKY_KG,
  JD_RATES,
  MY_RATES,
  PAINTING_SIZES,
  ZONES,
  myBreakdown,
  myCosts,
  myFees,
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

export type MyFields = {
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
  jdOn: boolean
  jdInbound: string
  jdOutbound: string
  jdPackaging: string
  jdPeak: string
  sl: string
  sw: string
  sh: string
  jdStorage: string
  jdDays: string
  carton: string
  returns: string
  bxp: boolean
  agencyOn: boolean
  agency: string
  affiliate: string
  /** Brien, 13 Dec 2026: Malaysian sales tax at import, %, and import duty, %. */
  importTax: string
  importDuty: string
  /** Brien, 13 Dec 2026: "We don't pay sst." Off by default. */
  sstOn: boolean
}
type Fields = MyFields

const money = (v: number) => String(+v.toFixed(2))

/** The fields a painting size fills in: carton, parcel size and storage size. */
function sizeFields(name: string): Partial<Fields> {
  const s = PAINTING_SIZES.find((x) => x.name === name)
  if (!s) return {}
  const [l, w, h] = s.box.map(String)
  const [sl, sw, sh] = s.stock.map(String)
  return { l, w, h, sl, sw, sh, carton: money(s.carton) }
}

const START: Fields = {
  cost: '',
  currency: 'CNY',
  // Brien, 13 Dec 2026: the 5% is only for buys a sourcing agent found; off unless switched on.
  agentFee: false,
  rate: String(MY_RATES.myrPerSgd),
  kg: '5',
  l: '',
  w: '',
  h: '',
  sl: '',
  sw: '',
  sh: '',
  zone: 'west',
  freeShipping: false,
  shipping: '',
  freight: '',
  jdOn: true,
  jdInbound: String(JD_RATES.inbound),
  jdOutbound: String(JD_RATES.outbound),
  jdPackaging: String(JD_RATES.packaging),
  jdPeak: String(JD_RATES.peak * 100),
  jdStorage: String(JD_RATES.storagePerCbmDay),
  jdDays: String(JD_RATES.days),
  carton: '',
  returns: '',
  bxp: false,
  agencyOn: false,
  agency: String(MY_RATES.agency * 100),
  affiliate: String(MY_RATES.affiliate * 100),
  // Brien's CNY 580 per CBM freight is all inclusive, and he pays no SST.
  importTax: '0',
  importDuty: '0',
  sstOn: false,
  // Opens on the smallest painting, whose 62.5 × 62.5 × 6 cm carton bills as 5 kg.
  ...sizeFields('60×60'),
}

type Saved = { fields: Fields; price: number | null }

/** The Malaysia calculator's figures as last typed on this phone (the whole-list view prices with them). */
export function loadMyFields(): MyFields {
  return load().fields
}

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
export function myInputOf(f: MyFields): MyInput {
  return {
    cost: num(f.cost),
    currency: f.currency,
    agentFee: f.agentFee,
    myrPerSgd: num(f.rate) ?? 0,
    kg: num(f.kg),
    dims: [num(f.l), num(f.w), num(f.h)],
    stock: f.sl || f.sw || f.sh ? [num(f.sl), num(f.sw), num(f.sh)] : undefined,
    zone: f.zone,
    freeShipping: f.freeShipping,
    shippingOverride: num(f.shipping),
    freightOverride: num(f.freight),
    warehouse: f.jdOn
      ? {
          inbound: num(f.jdInbound),
          outbound: num(f.jdOutbound),
          packaging: num(f.jdPackaging),
          peak: (num(f.jdPeak) ?? 0) / 100,
          storagePerCbmDay: num(f.jdStorage),
          days: num(f.jdDays),
        }
      : null,
    carton: num(f.carton),
    returns: (num(f.returns) ?? 0) / 100,
    bxp: f.bxp,
    agency: f.agencyOn ? (num(f.agency) ?? 0) / 100 : null,
    affiliateRate: (num(f.affiliate) ?? 0) / 100,
    importTax: (num(f.importTax) ?? 0) / 100,
    importDuty: (num(f.importDuty) ?? 0) / 100,
    sst: f.sstOn,
  }
}

const rm = (v: number, dp = 2) =>
  (v < 0 ? '-RM' : 'RM') + Math.abs(v).toLocaleString('en-MY', { minimumFractionDigits: dp, maximumFractionDigits: dp })
const pct = (v: number) => `${(v * 100).toFixed(1)}%`
/** A TikTok rate, to two places with no trailing zeros: 14.04%, 13%. */
const rate = (v: number) => `${+(v * 100).toFixed(2)}%`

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

  const input = myInputOf(f)
  const costs = myCosts(input)
  const fees = myFees({ sst: f.sstOn })
  const marks = costs && {
    hostEven: myListPrice(costs, 0, false),
    host: myListPrice(costs, MY_RATES.target, false),
    affEven: myListPrice(costs, 0, true),
    aff: myListPrice(costs, MY_RATES.target, true),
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
            <MyResult title="If we host" tone="host" price={p} affiliate={false} costs={costs} />
            <MyResult title="Affiliate sells" tone="aff" price={p} affiliate costs={costs} />
          </div>
          <MyBreakdownCard price={p} costs={costs} />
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
            label={f.agentFee ? '5% sourcing agent fee: added to the supplier cost' : '5% sourcing agent fee: off'}
            onToggle={() => set('agentFee', !f.agentFee)}
          />
          <Field label="RM per S$1" suffix="RM">
            <ClearInput value={f.rate} inputMode="decimal" onValue={(v) => set('rate', v)} label="Ringgit per Singapore dollar" suffix />
          </Field>
          <Field label="Packed weight" suffix="kg">
            <ClearInput value={f.kg} inputMode="decimal" onValue={(v) => set('kg', v)} label="Packed weight in kg" suffix />
          </Field>
          <Segmented
            label="Painting size (cm)"
            value={PAINTING_SIZES.find((x) => x.box.map(String).join() === [f.l, f.w, f.h].join())?.name ?? ''}
            options={PAINTING_SIZES.map((x) => [x.name, x.name])}
            onPick={(v) =>
              setF((old) => {
                const next = { ...old, ...sizeFields(v) }
                setPriceState(null)
                setPriceText('')
                save(next, null)
                return next
              })
            }
          />
          <span className="block text-xs text-muted">Carton L × W × H (cm): for the size weight and sea freight</span>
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
          {costs?.volumetric != null && costs.volumetric > (num(f.kg) ?? 0) && (
            <p className="text-xs text-warn">
              Size weight {costs.volumetric.toFixed(1)} kg is more than the scale weight, so shipping is charged on {costs.kg.toFixed(1)} kg.
            </p>
          )}
          {costs?.oversize && (
            <p className="text-xs text-bad">Over TikTok's Standard size limit (a side of 150 cm, or 300 cm all round): it may need bulky shipping.</p>
          )}
          {costs?.bulky && <p className="text-xs text-bad">Over {BULKY_KG} kg: TikTok's bulky rate card applies, which this does not price.</p>}
          <Segmented label="Ship to" value={f.zone} options={ZONES.map(([z, t]) => [z, t])} onPick={(v) => set('zone', v as Zone)} />
          <Switch
            on={f.freeShipping}
            label={f.freeShipping ? 'Free shipping: we pay the shipping fee' : f.sstOn ? 'Buyer pays shipping (we pay the 6% SST on it)' : 'Buyer pays shipping'}
            onToggle={() => set('freeShipping', !f.freeShipping)}
          />
          <Switch
            on={f.bxp}
            label={f.bxp ? `Bonus Extra Programme: on (${rate(fees.commissionBxp)} + ${rate(fees.bxp)})` : `Bonus Extra Programme: off (${rate(fees.commissionNonBxp)})`}
            onToggle={() => set('bxp', !f.bxp)}
          />
          <Switch
            on={f.sstOn}
            label={f.sstOn ? 'Malaysian SST: paid on TikTok fees (8%), shipping and JD (6%)' : 'Malaysian SST: not paid'}
            onToggle={() => set('sstOn', !f.sstOn)}
          />
          <Switch
            on={f.agencyOn}
            label={f.agencyOn ? 'Agency commission: on, taken from every sale' : 'Agency commission: off'}
            onToggle={() => set('agencyOn', !f.agencyOn)}
          />
          {f.agencyOn && (
            <Field label="Agency commission (iStoreISend)" suffix="%">
              <ClearInput value={f.agency} inputMode="decimal" onValue={(v) => set('agency', v)} label="Agency commission in percent" suffix />
            </Field>
          )}
          <div className="grid grid-cols-2 gap-2">
            <Field label={f.jdOn && f.sstOn ? 'Carton + padding, before SST' : 'Carton + padding'} suffix="RM">
              <ClearInput value={f.carton} inputMode="decimal" placeholder="0" onValue={(v) => set('carton', v)} label="Carton box per painting in RM" suffix />
            </Field>
            <Field label="Affiliate commission" suffix="%">
              <ClearInput value={f.affiliate} inputMode="decimal" onValue={(v) => set('affiliate', v)} label="Affiliate commission in percent" suffix />
            </Field>
            <Field label="Returns we pay for" suffix="%">
              <ClearInput value={f.returns} inputMode="decimal" placeholder="0" onValue={(v) => set('returns', v)} label="Share of orders returned at our cost in percent" suffix />
            </Field>
          </div>
          <Switch
            on={f.jdOn}
            label={f.jdOn ? 'JD warehouse: fees added per piece' : 'JD warehouse: off'}
            onToggle={() => set('jdOn', !f.jdOn)}
          />
          {f.jdOn && (
            <div className="space-y-2">
              <div className="grid grid-cols-2 gap-2">
                {(
                  [
                    ['jdInbound', 'Inbound RM'],
                    ['jdOutbound', 'Pick and pack RM'],
                    ['jdPackaging', 'Packaging RM'],
                    ['jdPeak', 'Peak season, Oct to Dec %'],
                  ] as const
                ).map(([k, name]) => (
                  <Field key={k} label={name}>
                    <ClearInput value={f[k]} inputMode="decimal" placeholder="0" onValue={(v) => set(k, v)} label={`JD ${name.toLowerCase()}`} />
                  </Field>
                ))}
                <Field label="Storage RM / CBM / day">
                  <ClearInput value={f.jdStorage} inputMode="decimal" onValue={(v) => set('jdStorage', v)} label="JD storage per CBM per day in RM" />
                </Field>
                <Field label="Days in storage" suffix="days">
                  <ClearInput value={f.jdDays} inputMode="numeric" onValue={(v) => set('jdDays', v)} label="Days in storage" suffix />
                </Field>
              </div>
              <span className="block text-xs text-muted">Painting as JD stores it, L × W × H (cm): storage is billed on this</span>
              <div className="grid grid-cols-3 gap-2">
                {(['sl', 'sw', 'sh'] as const).map((k) => (
                  <ClearInput
                    key={k}
                    value={f[k]}
                    inputMode="decimal"
                    placeholder={k.slice(1).toUpperCase()}
                    label={`Stored painting ${k === 'sl' ? 'length' : k === 'sw' ? 'width' : 'height'} in cm`}
                    onValue={(v) => set(k, v)}
                  />
                ))}
              </div>
              <p className="text-xs text-faint">
                From JD's November bill: inspection sits inside the inbound fee and there is no sorting charge. Set peak season to 0
                from January to September. {f.sstOn ? 'JD adds 6% SST to every fee and to the cartons; it is included here.' : 'No SST is added.'}
              </p>
              {costs?.warehouse && costs.warehouse.cbm === 0 && (
                <p className="text-xs text-warn">Pick a painting size or type the stored size to add storage.</p>
              )}
            </div>
          )}
          <div className="grid grid-cols-2 gap-2">
            <Field label="Shipping RM">
              <ClearInput value={f.shipping} inputMode="decimal" placeholder="J&T" onValue={(v) => set('shipping', v)} label="Shipping fee in RM before SST" />
            </Field>
            <Field label="Freight RM">
              <ClearInput value={f.freight} inputMode="decimal" placeholder="by size" onValue={(v) => set('freight', v)} label="Freight to Malaysia per painting in RM" />
            </Field>
            <Field label="Sales tax at import" suffix="%">
              <ClearInput value={f.importTax} inputMode="decimal" placeholder="0" onValue={(v) => set('importTax', v)} label="Malaysian sales tax at import in percent" suffix />
            </Field>
            <Field label="Import duty" suffix="%">
              <ClearInput value={f.importDuty} inputMode="decimal" placeholder="0" onValue={(v) => set('importDuty', v)} label="Import duty in percent" suffix />
            </Field>
          </div>
          <p className="text-xs text-faint">
            Freight is CN¥{MY_RATES.freightCnyPerCbm} per CBM of carton, China to Malaysia, all inclusive. Leave import tax and duty at 0
            unless your freight stops covering them: customs charges 10% sales tax on wall art, and duty is 0% with a Form E.
          </p>
          <div className="border-t border-line pt-2 text-sm">
            <Row label={f.agentFee ? 'Cost + 5% agent' : 'Cost, no agent fee'} value={costs ? rm(costs.base) : '-'} />
            <Row label="Freight to Malaysia" value={costs ? rm(costs.freight) : '-'} />
            {costs && costs.importTax > 0 && <Row label="Import duty + sales tax" value={rm(costs.importTax)} />}
            <Row label={f.jdOn && f.sstOn ? 'Carton + padding, with SST' : 'Carton + padding'} value={costs ? rm(costs.carton) : '-'} />
            {costs?.warehouse && (
              <Row
                label={`JD handling + ${num(f.jdDays) ?? 0} days storage${f.sstOn ? ' + SST' : ''}`}
                value={`${rm(costs.warehouse.handling)} + ${rm(costs.warehouse.storage)}${f.sstOn ? ` + ${rm(costs.warehouse.sst)}` : ''}`}
              />
            )}
            {costs && costs.returns > 0 && <Row label="Returns we pay for (per order)" value={rm(costs.returns)} />}
            <Row
              label={`Shipping ${costs?.estimatedShipping ? '(J&T estimate) ' : ''}${costs ? rm(costs.shippingFee) : ''} on ${costs ? costs.kg.toFixed(1) : '-'} kg`}
              value={costs ? `we pay ${rm(costs.sellerShipping)}` : '-'}
            />
            <Row label="Platform support fee" value={rm(fees.platformFee)} />
          </div>
        </section>
      </div>

      <p className="order-5 md:col-start-2 text-[11px] text-faint px-1">
        TikTok Shop MY fees as quoted with 8% SST, read 12 Dec 2026: commission 14.04% (Home Decor, the nearest category to wall art;
        11.34% with the Bonus Extra Programme plus its 4.86% fee), transaction 3.78% (on price plus buyer-paid shipping), platform
        support fee RM0.54 an order (kept by TikTok even on returns), 6% SST on shipping. With SST off, the sums take the 8% out of
        TikTok's fees and add no 6% on shipping or JD. Not in the sums: TikTok PayLater orders
        (transaction 4.86%) and campaign days for the Bonus Extra Programme (7.02%, capped at RM54 an item). Shipping is billed on
        whole kilos, at least 1 kg; the fee itself is J&T's public counter price, not TikTok's own rate card, so treat it as an
        estimate until it is checked against Seller Center. JD fees and carton prices come from JD's November 2026 bill and its
        10 Dec 2026 consumables pricing. Freight is your CN¥580 per CBM landed rate. Prices round up
        to the next ringgit. Typed figures stay on this device.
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
}: {
  title: string
  tone: 'host' | 'aff'
  price: number
  affiliate: boolean
  costs: NonNullable<ReturnType<typeof myCosts>>
}) {
  const net = myBreakdown(price, costs, affiliate).net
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

function MyBreakdownCard({ price, costs }: { price: number; costs: NonNullable<ReturnType<typeof myCosts>> }) {
  const bxp = costs.bxp
  const b = myBreakdown(price, costs, false)
  const aff = myBreakdown(price, costs, true)
  const fees = myFees(costs)
  return (
    <section className="order-4 min-w-0 md:col-start-2 md:row-start-3 bg-raised border border-line2 rounded-xl p-3 text-sm" aria-label="Where the ringgit goes">
      <p className="text-xs font-semibold tracking-wide text-muted uppercase mb-1">Where the ringgit goes · we host</p>
      <Row label="Selling price" value={rm(price)} />
      <Row label={`Commission ${rate(bxp ? fees.commissionBxp : fees.commissionNonBxp)}`} value={rm(-b.commission)} />
      {bxp && <Row label={`Bonus Extra Programme ${rate(fees.bxp)}`} value={rm(-b.bxp)} />}
      <Row label={`Transaction ${rate(fees.transaction)}`} value={rm(-b.transaction)} />
      <Row label="Platform support fee" value={rm(-b.platform)} />
      {costs.agency > 0 && <Row label={`Agency ${pct(costs.agency)}`} value={rm(-b.agency)} />}
      <Row label="Shipping we pay" value={rm(-costs.sellerShipping)} />
      <Row label="Painting and freight" value={rm(-(costs.base + costs.freight))} />
      {costs.importTax > 0 && <Row label="Import duty + sales tax" value={rm(-costs.importTax)} />}
      <Row label="Carton + padding" value={rm(-costs.carton)} />
      {costs.warehouse && <Row label={costs.sst ? 'JD warehouse, with SST' : 'JD warehouse'} value={rm(-costs.packing)} />}
      {costs.returns > 0 && <Row label="Returns we pay for" value={rm(-costs.returns)} />}
      <Row label="Net profit" value={rm(b.net)} />
      <Row label={`Affiliate ${pct(costs.affiliateRate)} (if an affiliate sells)`} value={rm(-aff.affiliate)} />
    </section>
  )
}
