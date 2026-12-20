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
  myTargetLabel,
  type MyCurrency,
  type MyInput,
  type Zone,
} from './calc-my'
import { BreakdownDetails, ClearInput, Field, Fold, HowWorked, MarginRing, Row, Segmented, Switch } from './ui'
import { myPriceBreakdown } from './breakdown'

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
  agencyOn: true,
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
    // Brien, 13 Dec 2026: Isis (iStoreISend) runs every Malaysia livestream and takes 10% of each sale.
    // The switch takes Isis off without losing the typed % (the sheet's ISIS AGENCY? YES/NO).
    agency: f.agencyOn ? (num(f.agency) ?? 0) / 100 : 0,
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
      // A new painting (or new costs) starts again at its target (MY_RATES.target) price.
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
  // One price per painting: Isis sells every one, so there is no host or affiliate split.
  const marks = costs && {
    even: myListPrice(costs, 0, false),
    target: myListPrice(costs, MY_RATES.target, false),
  }
  const p = price ?? marks?.target ?? null

  return (
    <div className="flex flex-col gap-3 pb-2 md:grid md:grid-cols-[minmax(0,320px)_minmax(0,1fr)] md:grid-rows-[auto_auto_auto_1fr] md:items-start">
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
                ['Break-even', marks.even, 'text-bad border-bad-line'],
                [`${myTargetLabel()} net profit after Isis`, marks.target, 'text-host border-host'],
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
        {costs && (
          <p className="text-xs text-faint">
            Cost to cover <span className="font-semibold tabular-nums text-fg2">{rm(costs.fixed)}</span> a painting, before Isis and
            TikTok's percentage fees.
          </p>
        )}
      </section>

      {costs && p != null && (
        <>
          <div className="order-2 min-w-0 md:col-start-2 md:row-start-2">
            <MyResult title="Net profit after Isis" price={p} costs={costs} />
          </div>
          <MyBreakdownCard price={p} input={input} costs={costs} />
        </>
      )}

      <div className="order-3 min-w-0 md:col-start-1 md:row-start-1 md:row-span-4">
        <section className="bg-raised border border-line2 rounded-xl p-3 space-y-3" aria-label="What one painting costs">
          <p className="text-xs font-semibold tracking-wide text-muted uppercase">What one painting costs</p>
          {/* Brien, 14 Dec 2026: "Currency for the supplier cost can go up to the same row as the supplier cost". */}
          <div className="grid grid-cols-[minmax(0,1fr)_auto] md:grid-cols-1 items-end gap-2">
            <Field label="Supplier cost">
              <ClearInput value={f.cost} inputMode="decimal" onValue={(v) => set('cost', v)} label="Supplier cost per painting" />
            </Field>
            <Segmented label="Currency" fit value={f.currency} options={[['CNY', 'CNY'], ['USD', 'USD'], ['SGD', 'SGD'], ['MYR', 'MYR']]} onPick={(v) => set('currency', v as MyCurrency)} />
          </div>
          <Switch
            on={f.agentFee}
            label={f.agentFee ? '5% sourcing agent fee: added to the supplier cost' : '5% sourcing agent fee: off'}
            onToggle={() => set('agentFee', !f.agentFee)}
          />
          <Segmented
            label="Painting size (cm)"
            cols={3}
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
          {costs?.volumetric != null && costs.volumetric > (num(f.kg) ?? 0) && (
            <p className="text-xs text-warn">
              Size weight {costs.volumetric.toFixed(1)} kg is more than the scale weight, so shipping is charged on {costs.kg.toFixed(1)} kg.
            </p>
          )}
          {costs?.oversize && (
            <p className="text-xs text-bad">Over TikTok's Standard size limit (a side of 150 cm, or 300 cm all round): it may need bulky shipping.</p>
          )}
          {costs?.bulky && <p className="text-xs text-bad">Over {BULKY_KG} kg: TikTok's bulky rate card applies, which this does not price.</p>}
          <Fold
            title="Shipping"
            hint={`${ZONES.find(([z]) => z === f.zone)?.[1] ?? ''} · ${f.freeShipping ? 'free shipping' : 'buyer pays'}${costs ? ` · ${costs.kg.toFixed(1)} kg` : ''}`}
          >
            <Segmented label="Ship to" value={f.zone} options={ZONES.map(([z, t]) => [z, t])} onPick={(v) => set('zone', v as Zone)} />
            <Switch
              on={f.freeShipping}
              label={f.freeShipping ? 'Free shipping: we pay the shipping fee' : f.sstOn ? 'Buyer pays shipping (we pay the 6% SST on it)' : 'Buyer pays shipping'}
              onToggle={() => set('freeShipping', !f.freeShipping)}
            />
            <Field label="Packed weight" suffix="kg">
              <ClearInput value={f.kg} inputMode="decimal" onValue={(v) => set('kg', v)} label="Packed weight in kg" suffix />
            </Field>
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
            <Field label="Shipping RM">
              <ClearInput value={f.shipping} inputMode="decimal" placeholder="J&T" onValue={(v) => set('shipping', v)} label="Shipping fee in RM before SST" />
            </Field>
          </Fold>
          <Fold title="Isis and TikTok fees" hint={`Isis ${f.agencyOn ? `${f.agency || 0}%` : 'off'} · BXP ${f.bxp ? 'on' : 'off'} · SST ${f.sstOn ? 'on' : 'off'}`}>
            <div className="grid grid-cols-2 gap-2">
              <Field label="Isis commission" suffix="%">
                <ClearInput value={f.agency} inputMode="decimal" onValue={(v) => set('agency', v)} label="Isis commission in percent" suffix />
              </Field>
              <Field label={f.jdOn && f.sstOn ? 'Carton + padding, before SST' : 'Carton + padding'} suffix="RM">
                <ClearInput value={f.carton} inputMode="decimal" placeholder="0" onValue={(v) => set('carton', v)} label="Carton box per painting in RM" suffix />
              </Field>
              <Field label="Returns we pay for" suffix="%">
                <ClearInput value={f.returns} inputMode="decimal" placeholder="0" onValue={(v) => set('returns', v)} label="Share of orders returned at our cost in percent" suffix />
              </Field>
            </div>
            <Switch
              on={f.agencyOn}
              label={f.agencyOn ? `Isis agency: on, ${f.agency || 0}% of each sale` : 'Isis agency: off, no agency on this sale'}
              onToggle={() => set('agencyOn', !f.agencyOn)}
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
          </Fold>
          <Fold title="JD warehouse" hint={f.jdOn ? 'on' : 'off'}>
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
          </Fold>
          <Fold title="Freight and import" hint={`CN¥${MY_RATES.freightCnyPerCbm} per CBM · RM${f.rate || '-'} per S$1`}>
            <div className="grid grid-cols-2 gap-2">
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
            <Field label="RM per S$1" suffix="RM">
              <ClearInput value={f.rate} inputMode="decimal" onValue={(v) => set('rate', v)} label="Ringgit per Singapore dollar" suffix />
            </Field>
            <p className="text-xs text-faint">
              Freight is CN¥{MY_RATES.freightCnyPerCbm} per CBM of carton, China to Malaysia, all inclusive. Leave import tax and duty at 0
              unless your freight stops covering them: customs charges 10% sales tax on wall art, and duty is 0% with a Form E.
            </p>
          </Fold>
          <div className="border-t border-line pt-2 text-sm">
            <Row label={f.agentFee ? 'Cost + 5% agent' : 'Cost, no agent fee'} value={costs ? rm(costs.base) : '-'} />
            <Row label="Freight to Malaysia" value={costs ? rm(costs.freight) : '-'} />
            {costs && costs.importTax > 0 && <Row label="Import duty + sales tax" value={rm(costs.importTax)} />}
            <Row label={f.jdOn && f.sstOn ? 'Carton + padding, with SST' : 'Carton + padding'} value={costs ? rm(costs.carton) : '-'} />
            {costs?.warehouse && (
              <Row
                label={`JD warehouse, ${num(f.jdDays) ?? 0} days${f.sstOn ? ' + SST' : ''}`}
                value={rm(costs.warehouse.handling + costs.warehouse.storage + (f.sstOn ? costs.warehouse.sst : 0))}
              />
            )}
            {costs && costs.returns > 0 && <Row label="Returns we pay for (per order)" value={rm(costs.returns)} />}
            <Row
              label={f.freeShipping ? 'Shipping (free shipping)' : 'Shipping (buyer pays)'}
              value={costs ? rm(costs.sellerShipping) : '-'}
            />
            <Row label="Platform support fee" value={rm(fees.platformFee)} />
            {costs && (
              <div className="mt-1 flex items-baseline justify-between gap-3 border-t border-line pt-2">
                <span className="font-semibold text-fg">Cost to cover</span>
                <span className="font-bold tabular-nums text-fg">{rm(costs.fixed)}</span>
              </div>
            )}
          </div>
        </section>
      </div>

      <HowWorked>
        TikTok Shop MY fees as quoted with 8% SST, read 12 Dec 2026: commission 14.04% (Home Decor, the nearest category to wall art;
        11.34% with the Bonus Extra Programme plus its 4.86% fee), transaction 3.78% (on price plus buyer-paid shipping), platform
        support fee RM0.54 an order (kept by TikTok even on returns), 6% SST on shipping. With SST off, the sums take the 8% out of
        TikTok's fees and add no 6% on shipping or JD. Not in the sums: TikTok PayLater orders
        (transaction 4.86%) and campaign days for the Bonus Extra Programme (7.02%, capped at RM54 an item). Shipping is billed on
        whole kilos, at least 1 kg; the fee itself is J&T's public counter price, not TikTok's own rate card, so treat it as an
        estimate until it is checked against Seller Center. JD fees and carton prices come from JD's November 2026 bill and its
        10 Dec 2026 consumables pricing. Freight is your CN¥580 per CBM landed rate. Prices round up
        to the next ringgit. Typed figures stay on this device.
      </HowWorked>
    </div>
  )
}

const VERDICT = {
  ok: ['OK to sell', 'bg-ok-tint text-ok'],
  thin: ['Under target', 'bg-warn-tint text-warn'],
  loss: ['Loss', 'bg-bad-tint text-bad'],
} as const

function MyResult({ title, price, costs }: { title: string; price: number; costs: NonNullable<ReturnType<typeof myCosts>> }) {
  const net = myBreakdown(price, costs, false).net
  const margin = net / price
  const [word, chip] = VERDICT[net < 0 ? 'loss' : margin + 1e-9 < MY_RATES.target ? 'thin' : 'ok']
  const target = myListPrice(costs, MY_RATES.target, false)
  return (
    <section className="min-w-0 rounded-xl border bg-raised p-3 border-host flex items-center gap-3" aria-label={title}>
      <MarginRing margin={margin} target={MY_RATES.target} tone={net < 0 ? 'bad' : 'host'} />
      <div className="min-w-0 flex-1">
        <p className="text-[11px] font-bold tracking-wider uppercase truncate text-host">{title}</p>
        <p className={`mt-0.5 text-lg sm:text-2xl font-bold tabular-nums truncate ${net < 0 ? 'text-bad' : 'text-fg'}`}>{rm(net)}</p>
        <p className="text-xs text-faint truncate">net profit per painting · {pct(margin)}</p>
        {target != null && target !== price && (
          <p className="text-xs text-faint truncate">
            {rm(Math.abs(target - price), 0)} {price < target ? 'under' : 'over'} the {myTargetLabel()} price of {rm(target, 0)}
          </p>
        )}
      </div>
      <span className={`self-start shrink-0 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold ${chip}`}>{word}</span>
    </section>
  )
}

function MyBreakdownCard({ price, input, costs }: { price: number; input: MyInput; costs: NonNullable<ReturnType<typeof myCosts>> }) {
  return (
    <section className="order-4 min-w-0 md:col-start-2 md:row-start-3 bg-raised border border-line2 rounded-xl px-3 py-1 text-sm" aria-label="Where the ringgit goes">
      <p className="pt-2 text-xs font-semibold tracking-wide text-muted uppercase">Where the ringgit goes</p>
      <BreakdownDetails b={myPriceBreakdown(price, input, costs)} money={(v) => rm(v)} />
    </section>
  )
}
