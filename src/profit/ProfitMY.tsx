import { useMemo, useState } from 'react'
import {
  AFFILIATE_TYPES,
  JD_RATES,
  MY_RATES,
  PAINTING_SIZES,
  ZONES,
  affRate,
  getMyOverrides,
  myBreakdown,
  myCosts,
  myFees,
  myListPrice,
  myRateValue,
  myTargetLabel,
  mySheetValue,
  type AffType,
  type MyCosts,
  type MyCurrency,
  type MyInput,
  type MyOverrideKey,
  type PaintingSize,
  type Zone,
} from './calc-my'
import { BreakdownDetails, ClearInput, Field, Fold, HowWorked, MarginRing, Row, Segmented, Switch } from './ui'
import { myPriceBreakdown } from './breakdown'
import { useRates, type MyRatesState } from './rates'
import { editedKeys, resetMyOverrides, setMyOverride, useMyOverrides } from './my-rates'

/**
 * Sinaran Kayangan: TikTok Shop Malaysia profit for one item, in ringgit.
 *
 * Brien, 12 Dec 2026, on his Malaysia side business: J&T Malaysia rates,
 * TikTok Malaysia commission for wall art, 5 kg as the default weight because
 * the paintings are big but under 5 kg packed.
 *
 * Owner, 20 Dec 2026: every rate follows the sheet's Settings - MY tab by
 * default, and any of them can be typed over on this device ("Adjust rates")
 * to price other items: storage boxes, a different storage rate, a different
 * carton price. Painting sizes are only shortcuts: any item can be priced from
 * its own carton sides, weight and carton price. Typed figures stay on this
 * device.
 */

const KEY = 'tikshop.profit.my'

export type MyFields = {
  cost: string
  currency: MyCurrency
  agentFee: boolean
  kg: string
  l: string
  w: string
  h: string
  zone: Zone
  freeShipping: boolean
  shipping: string
  freight: string
  jdOn: boolean
  sl: string
  sw: string
  sh: string
  /** Carton + padding, RM; empty means the size preset's price from the sheet (0 for a custom size). */
  carton: string
  /** Returns we pay for, %; empty means the sheet's default. */
  returns: string
  bxp: boolean
  agencyOn: boolean
  /** Who sells besides us: no affiliate, or a Streamer, TAP or TSP, each one % of the sale. */
  affType: AffType
  /** Brien, 13 Dec 2026: Malaysian sales tax at import, %, and import duty, %. */
  importTax: string
  importDuty: string
  /** Brien, 13 Dec 2026: "We don't pay sst." Off by default. */
  sstOn: boolean
}
type Fields = MyFields

/**
 * A typed number, or null. A comma is read as a thousands separator in
 * "1,200" and as the decimal point in "120,5"; anything else that is not a
 * plain number (letters, two points) is null rather than a guess.
 */
export const num = (s: string): number | null => {
  let t = (s ?? '').trim().replace(/\s+/g, '')
  if (!t) return null
  if (/^-?\d{1,3}(,\d{3})+(\.\d+)?$/.test(t)) t = t.replace(/,/g, '')
  else if (/^-?\d*,\d+$/.test(t)) t = t.replace(',', '.')
  if (!/^-?(\d+\.?\d*|\.\d+)$/.test(t)) return null
  const v = Number(t)
  return Number.isFinite(v) ? v : null
}

/** The fields a size preset fills in: the carton sides and the size JD stores it at. Its carton price follows the sheet. */
function sizeFields(s: PaintingSize): Partial<Fields> {
  const [l, w, h] = s.box.map(String)
  const [sl, sw, sh] = s.stock.map(String)
  return { l, w, h, sl, sw, sh, carton: '' }
}

const near = (a: number | null, b: number) => a != null && Math.abs(a - b) < 1e-6

/** The size preset whose carton these sides are, if any. */
export function presetOf(f: Pick<Fields, 'l' | 'w' | 'h'>): PaintingSize | null {
  const [l, w, h] = [num(f.l), num(f.w), num(f.h)]
  return PAINTING_SIZES.find((s) => near(l, s.box[0]) && near(w, s.box[1]) && near(h, s.box[2])) ?? null
}

const START: Fields = {
  cost: '',
  currency: 'CNY',
  // Brien, 13 Dec 2026: the agent fee is only for buys a sourcing agent found; off unless switched on.
  agentFee: false,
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
  carton: '',
  returns: '',
  bxp: false,
  agencyOn: true,
  affType: 'none',
  // Brien's CNY 780 per CBM grey-channel freight includes all taxes, SST and tariffs, and he pays no SST.
  importTax: '0',
  importDuty: '0',
  sstOn: false,
  // Opens on the smallest painting, whose 62.5 × 62.5 × 6 cm carton bills as 5 kg.
  ...sizeFields(PAINTING_SIZES[0]!),
}

type Saved = { fields: Fields; price: number | null }

/**
 * Fields that held a rate before 20 Dec 2026, with the figure every phone
 * opened on. A saved value equal to it is dropped (so the rate follows the
 * sheet); a value the user had changed becomes an override, so nothing typed
 * is lost and the screen says it differs from the sheet.
 */
const OLD_RATE_FIELDS: [field: string, key: MyOverrideKey, builtin: number, scale: number][] = [
  ['rate', 'myrPerSgd', 3.19, 1],
  ['agency', 'agency', 10, 100],
  ['jdInbound', 'jdInbound', 0.54, 1],
  ['jdOutbound', 'jdOutbound', 0.97, 1],
  ['jdPackaging', 'jdPackaging', 0.85, 1],
  ['jdPeak', 'jdPeak', 10, 100],
  ['jdStorage', 'jdStoragePerCbmDay', 1.2, 1],
  ['jdDays', 'jdDays', 30, 1],
]

/** The Malaysia calculator's figures as last typed on this phone (the whole-list view prices with them). */
export function loadMyFields(): MyFields {
  return load().fields
}

function load(): Saved {
  try {
    const raw = localStorage.getItem(KEY)
    if (!raw) return { fields: START, price: null }
    const s = JSON.parse(raw) as Partial<Saved>
    const old = { ...(s.fields ?? {}) } as Record<string, unknown>
    let migrated = false
    const overrides = getMyOverrides()
    for (const [field, key, builtin, scale] of OLD_RATE_FIELDS) {
      if (!(field in old)) continue
      migrated = true
      const v = typeof old[field] === 'string' ? num(old[field] as string) : null
      if (v != null && !near(v, builtin) && overrides[key] == null) setMyOverride(key, v / scale)
      delete old[field]
    }
    if ('affiliate' in old) {
      delete old.affiliate
      migrated = true
    }
    const f = { ...START, ...(old as Partial<Fields>) }
    // A carton price that is just the preset's (as saved before 20 Dec) follows the sheet from now on.
    const preset = presetOf(f)
    if (migrated && preset && near(num(f.carton), preset.carton)) f.carton = ''
    if (!['CNY', 'USD', 'SGD', 'MYR'].includes(f.currency)) f.currency = START.currency
    if (!ZONES.some(([z]) => z === f.zone)) f.zone = START.zone
    if (!AFFILIATE_TYPES.some(([t]) => t === f.affType)) f.affType = 'none'
    const price = typeof s.price === 'number' && s.price > 0 ? s.price : null
    if (migrated) save(f, price)
    return { fields: f, price }
  } catch {
    return { fields: START, price: null }
  }
}

function save(fields: Fields, p: number | null) {
  try {
    localStorage.setItem(KEY, JSON.stringify({ fields, price: p }))
  } catch {
    /* private mode: the calculator still works, it just forgets */
  }
}

export function myInputOf(f: MyFields): MyInput {
  const preset = presetOf(f)
  const typedCarton = f.carton.trim() !== '' ? num(f.carton) : null
  const returns = f.returns.trim() !== '' ? (num(f.returns) ?? 0) / 100 : MY_RATES.returnsDefault
  return {
    cost: num(f.cost),
    currency: f.currency,
    agentFee: f.agentFee,
    myrPerSgd: MY_RATES.myrPerSgd,
    kg: num(f.kg),
    dims: [num(f.l), num(f.w), num(f.h)],
    // A stored side left empty is the carton's, as its placeholder shows.
    stock: f.sl || f.sw || f.sh ? [num(f.sl) ?? num(f.l), num(f.sw) ?? num(f.w), num(f.sh) ?? num(f.h)] : undefined,
    zone: f.zone,
    freeShipping: f.freeShipping,
    shippingOverride: num(f.shipping),
    freightOverride: num(f.freight),
    warehouse: f.jdOn
      ? {
          inbound: JD_RATES.inbound,
          outbound: JD_RATES.outbound,
          packaging: JD_RATES.packaging,
          peak: JD_RATES.peak,
          storagePerCbmDay: JD_RATES.storagePerCbmDay,
          days: JD_RATES.days,
        }
      : null,
    carton: typedCarton ?? preset?.carton ?? null,
    returns,
    bxp: f.bxp,
    // Brien, 13 Dec 2026: Isis (iStoreISend) runs every Malaysia livestream and takes its % of each sale.
    agency: f.agencyOn ? MY_RATES.agency : 0,
    affiliateRate: affRate(f.affType),
    importTax: (num(f.importTax) ?? 0) / 100,
    importDuty: (num(f.importDuty) ?? 0) / 100,
    sst: f.sstOn,
  }
}

const rm = (v: number, dp = 2) =>
  (v < 0 ? '-RM' : 'RM') + Math.abs(v).toLocaleString('en-MY', { minimumFractionDigits: dp, maximumFractionDigits: dp })
const pct = (v: number) => `${(v * 100).toFixed(1)}%`
/** A rate, to two places with no trailing zeros: 14.04%, 13%. */
const rate = (v: number) => `${+(v * 100).toFixed(2)}%`

/** Changing these starts a new item, so its price goes back to the target price; any other change keeps a typed price. */
const NEW_ITEM: (keyof Fields)[] = ['cost', 'currency']

const priceOf = (t: string | null) => {
  const v = t == null ? null : num(t)
  return v != null && v > 0 ? v : null
}

export default function ProfitMY() {
  useMyOverrides()
  const rs = useRates()
  const saved = useMemo(load, [])
  const [f, setF] = useState<Fields>(saved.fields)
  /** The price as typed, or null to follow the target price. '' while the box is cleared to type. */
  const [typed, setTyped] = useState<string | null>(saved.price != null ? String(saved.price) : null)

  const update = (patch: Partial<Fields>, newItem: boolean) => {
    const next = { ...f, ...patch }
    const t = newItem ? null : typed
    setF(next)
    if (newItem) setTyped(null)
    save(next, priceOf(t))
  }
  const set = <K extends keyof Fields>(k: K, v: Fields[K]) => update({ [k]: v } as Partial<Fields>, NEW_ITEM.includes(k))
  function setPrice(v: number | null) {
    const t = v == null ? null : String(Math.max(1, Math.round(v)))
    setTyped(t)
    save(f, priceOf(t))
  }

  const input = myInputOf(f)
  const costs = myCosts(input)
  const fees = myFees({ sst: f.sstOn })
  const target = MY_RATES.target
  const targetText = myTargetLabel()
  const isis = f.agencyOn ? ' after Isis' : ''
  const aff = AFFILIATE_TYPES.find(([t]) => t === f.affType)!
  const affOn = f.affType !== 'none'
  const marks = costs && {
    even: myListPrice(costs, 0, false),
    target: myListPrice(costs, target, false),
    affEven: affOn ? myListPrice(costs, 0, true) : null,
    affTarget: affOn ? myListPrice(costs, target, true) : null,
  }
  const auto = marks?.target ?? null
  const p = typed == null || typed.trim() === '' ? auto : priceOf(typed)
  const edited = editedKeys()
  const preset = presetOf(f)
  const sizeValue = preset?.name ?? 'custom'

  const markButtons: [label: string, v: number | null, tone: string, follow: boolean][] = marks
    ? [
        ['Break-even', marks.even, 'text-bad border-bad-line', false],
        [`${targetText} net profit${isis}`, marks.target, 'text-host border-host', true],
        ...(affOn
          ? ([
              [`${aff[1]} · break-even`, marks.affEven, 'text-bad border-bad-line', false],
              [`${aff[1]} · ${targetText} net profit`, marks.affTarget, 'text-aff border-aff', false],
            ] as [string, number | null, string, boolean][])
          : []),
      ]
    : []

  return (
    <div className="flex flex-col gap-3 pb-2 md:grid md:grid-cols-[minmax(0,320px)_minmax(0,1fr)] md:grid-rows-[auto_auto_auto_1fr] md:items-start">
      <section className="order-1 min-w-0 md:col-start-2 md:row-start-1 bg-raised border border-line2 rounded-xl p-3 space-y-3" aria-label="Selling price in ringgit">
        <div className="flex items-end justify-between gap-3">
          <label className="min-w-0 flex-1">
            <span className="block text-xs font-semibold tracking-wide text-muted uppercase">Selling price · TikTok Shop MY</span>
            <span className="flex items-baseline gap-1.5 min-w-0">
              <span className="text-xl font-semibold text-faint">RM</span>
              <input
                value={typed ?? (auto != null ? String(auto) : '')}
                placeholder={auto != null ? String(auto) : ''}
                inputMode="decimal"
                aria-label="Selling price in RM"
                disabled={!costs}
                onFocus={(e) => {
                  // Showing the target price: tapping the box clears it to type a new one (the target stays as the hint).
                  if (typed == null) setTyped('')
                  else e.target.select()
                }}
                onBlur={() => {
                  if (typed != null && priceOf(typed) == null) setPrice(null)
                }}
                onChange={(e) => {
                  const t = e.target.value
                  setTyped(t)
                  const v = priceOf(t)
                  if (v != null || t.trim() === '') save(f, v)
                }}
                style={{ fontSize: 40, lineHeight: 1.15 }}
                className="min-w-0 w-full bg-transparent font-bold tabular-nums text-fg outline-none border-b-2 border-transparent focus:border-accent placeholder:text-ghost disabled:text-ghost"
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
            {markButtons.map(([label, v, tone, follow]) => (
              <button
                key={label}
                type="button"
                disabled={v == null}
                aria-pressed={v != null && p === v}
                onClick={() => v != null && setPrice(follow ? null : v)}
                className={`min-w-0 min-h-11 px-3 py-1.5 rounded-lg border bg-sunken text-left tabular-nums ${tone} aria-pressed:bg-chip2 disabled:opacity-40`}
              >
                <span className="block text-[11px] font-semibold leading-tight">{label}</span>
                <span className="block text-base font-bold">{v == null ? 'n/a' : rm(v, 0)}</span>
              </button>
            ))}
          </div>
        ) : (
          <p className="text-sm text-faint py-2">Type the supplier cost of the item to see prices.</p>
        )}
        {costs && (
          <p className="text-xs text-faint">
            Cost to cover <span className="font-semibold tabular-nums text-fg2">{rm(costs.fixed)}</span> an item, before
            {f.agencyOn ? ' Isis and' : ''} TikTok's percentage fees.
          </p>
        )}
        {edited.length > 0 && (
          <div
            role="status"
            data-testid="my-edited-badge"
            className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border border-warn-line bg-warn-tint px-2.5 py-1.5 text-xs text-warn"
          >
            <span className="font-semibold">
              {edited.length} {edited.length === 1 ? 'rate' : 'rates'} changed from the Sheet
            </span>
            <span className="text-fg2">(this device only)</span>
            <button type="button" onClick={resetMyOverrides} className="ml-auto min-h-9 px-2 rounded-md font-semibold underline">
              Reset all
            </button>
          </div>
        )}
        <MyRatesLine my={rs.my} />
      </section>

      {costs && p != null && (
        <>
          <div className="order-2 min-w-0 md:col-start-2 md:row-start-2 space-y-3">
            <MyResult title={f.agencyOn ? 'Net profit after Isis' : 'Net profit, we sell'} price={p} costs={costs} affiliate={false} />
            {affOn && <MyResult title={`If a ${aff[1]} sells (${rate(costs.affiliateRate)})`} price={p} costs={costs} affiliate />}
          </div>
          <MyBreakdownCard price={p} input={input} costs={costs} />
        </>
      )}

      <div className="order-3 min-w-0 md:col-start-1 md:row-start-1 md:row-span-4 space-y-3">
        <section className="bg-raised border border-line2 rounded-xl p-3 space-y-3" aria-label="What one item costs">
          <p className="text-xs font-semibold tracking-wide text-muted uppercase">What one item costs</p>
          {/* Brien, 14 Dec 2026: currency on the supplier cost's row where it fits; on a phone (under 440 px) it takes its own
              row, as beside the four chips the cost box was 50 to 75 px wide and the typed cost hid behind the clear button. */}
          <div className="grid grid-cols-1 min-[440px]:grid-cols-[minmax(0,1fr)_auto] md:grid-cols-1 items-end gap-2">
            <Field label="Supplier cost">
              <ClearInput value={f.cost} inputMode="decimal" onValue={(v) => set('cost', v)} label="Supplier cost per item" />
            </Field>
            <Segmented label="Currency" fit value={f.currency} options={[['CNY', 'CNY'], ['USD', 'USD'], ['SGD', 'SGD'], ['MYR', 'MYR']]} onPick={(v) => set('currency', v as MyCurrency)} />
          </div>
          <Switch
            on={f.agentFee}
            label={f.agentFee ? `${rate(MY_RATES.agent)} sourcing agent fee: added to the supplier cost` : `${rate(MY_RATES.agent)} sourcing agent fee: off`}
            onToggle={() => set('agentFee', !f.agentFee)}
          />
          <Segmented
            label="Size preset (optional)"
            cols={4}
            value={sizeValue}
            options={[...PAINTING_SIZES.map((x) => [x.name, x.name] as [string, string]), ['custom', 'Custom']]}
            onPick={(v) => {
              const s = PAINTING_SIZES.find((x) => x.name === v)
              if (s) update(sizeFields(s), false)
              // Custom: start from empty sides and carton price, for any item (a storage box, a mirror).
              else if (sizeValue !== 'custom') update({ l: '', w: '', h: '', sl: '', sw: '', sh: '', carton: '' }, false)
            }}
          />
          <div>
            <span className="block text-xs text-muted mb-1">Carton L × W × H (cm): size weight, sea freight and storage</span>
            <div className="grid grid-cols-3 gap-2">
              {(['l', 'w', 'h'] as const).map((k) => (
                <ClearInput
                  key={k}
                  value={f[k]}
                  inputMode="decimal"
                  placeholder={k.toUpperCase()}
                  label={`Carton ${k === 'l' ? 'length' : k === 'w' ? 'width' : 'height'} in cm`}
                  onValue={(v) => set(k, v)}
                  clear="never"
                  compact
                />
              ))}
            </div>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <Field label="Packed weight" suffix="kg">
              <ClearInput value={f.kg} inputMode="decimal" onValue={(v) => set('kg', v)} label="Packed weight in kg" suffix clear="focus" />
            </Field>
            <Field label={f.jdOn && f.sstOn ? 'Carton + padding, before SST' : 'Carton + padding'} suffix="RM">
              <ClearInput
                value={f.carton}
                inputMode="decimal"
                placeholder={preset ? String(preset.carton) : '0'}
                onValue={(v) => set('carton', v)}
                label="Carton and padding per item in RM"
                suffix
                clear="focus"
              />
            </Field>
          </div>
          {preset && f.carton.trim() === '' && (
            <p className="text-xs text-faint">
              Carton + padding RM{preset.carton} from the {preset.name} preset (Settings - MY). Type a price to use your own.
            </p>
          )}
          {costs?.volumetric != null && costs.volumetric > (num(f.kg) ?? 0) && (
            <p className="text-xs text-warn">
              Size weight {costs.volumetric.toFixed(1)} kg is more than the scale weight, so shipping is charged on {costs.kg.toFixed(1)} kg.
            </p>
          )}
          {costs?.oversize && (
            <p className="text-xs text-bad">
              Over TikTok's Standard size limit (a side of {MY_RATES.maxSideCm} cm, or {MY_RATES.maxSumCm} cm all round): it may need bulky shipping.
            </p>
          )}
          {costs?.bulky && <p className="text-xs text-bad">Over {MY_RATES.bulkyKg} kg: TikTok's bulky rate card applies, which this does not price.</p>}
          <Segmented
            label="Affiliate"
            value={f.affType}
            options={AFFILIATE_TYPES.map(([t, name]) => [t, name])}
            onPick={(v) => set('affType', v as AffType)}
            fit
          />
          {aff[2] && <RateField k={aff[2]} label={`${aff[1]} commission % (one % of the sale; adjust here)`} unit="pct" aria={`${aff[1]} affiliate commission in percent`} />}
          <Fold
            title="Shipping"
            hint={`${ZONES.find(([z]) => z === f.zone)?.[1] ?? ''} · ${f.freeShipping ? 'free shipping' : 'buyer pays'}${costs ? ` · ${costs.kg.toFixed(1)} kg` : ''}`}
          >
            <Segmented label="Ship to" value={f.zone} options={ZONES.map(([z, t]) => [z, t])} onPick={(v) => set('zone', v as Zone)} wrap />
            <Switch
              on={f.freeShipping}
              label={f.freeShipping ? 'Free shipping: we pay the shipping fee' : f.sstOn ? `Buyer pays shipping (we pay the ${rate(MY_RATES.shippingSst)} SST on it)` : 'Buyer pays shipping'}
              onToggle={() => set('freeShipping', !f.freeShipping)}
            />
            <Field label="Shipping RM">
              <ClearInput value={f.shipping} inputMode="decimal" placeholder="J&T" onValue={(v) => set('shipping', v)} label="Shipping fee in RM before SST" />
            </Field>
          </Fold>
          <Fold title="Isis and TikTok fees" hint={`Isis ${f.agencyOn ? rate(MY_RATES.agency) : 'off'} · BXP ${f.bxp ? 'on' : 'off'} · SST ${f.sstOn ? 'on' : 'off'}`}>
            <Switch
              on={f.agencyOn}
              label={f.agencyOn ? `Isis agency: on, ${rate(MY_RATES.agency)} of each sale` : 'Isis agency: off, no agency on this sale'}
              onToggle={() => set('agencyOn', !f.agencyOn)}
            />
            <div className="grid grid-cols-2 gap-2">
              {f.agencyOn && <RateField k="agency" label="Isis commission %" unit="pct" aria="Isis commission in percent" />}
              <Field label="Returns we pay for" suffix="%">
                <ClearInput
                  value={f.returns}
                  inputMode="decimal"
                  placeholder={String(+(MY_RATES.returnsDefault * 100).toFixed(2))}
                  onValue={(v) => set('returns', v)}
                  label="Share of orders returned at our cost in percent"
                  suffix
                  clear="focus"
                />
              </Field>
            </div>
            <Switch
              on={f.bxp}
              label={f.bxp ? `Bonus Extra Programme: on (${rate(fees.commissionBxp)} + ${rate(fees.bxp)})` : `Bonus Extra Programme: off (${rate(fees.commissionNonBxp)})`}
              onToggle={() => set('bxp', !f.bxp)}
            />
            <Switch
              on={f.sstOn}
              label={
                f.sstOn
                  ? `Malaysian SST: paid on TikTok fees (${rate(MY_RATES.feeSst)}), shipping (${rate(MY_RATES.shippingSst)}) and JD (${rate(MY_RATES.jdSst)})`
                  : 'Malaysian SST: not paid'
              }
              onToggle={() => set('sstOn', !f.sstOn)}
            />
          </Fold>
          <Fold title="JD warehouse" hint={f.jdOn ? `on · RM${MY_RATES.jdStoragePerCbmDay} per CBM a day` : 'off'}>
            <Switch
              on={f.jdOn}
              label={f.jdOn ? 'JD warehouse: fees added per piece' : 'JD warehouse: off'}
              onToggle={() => set('jdOn', !f.jdOn)}
            />
            {f.jdOn && (
              <div className="space-y-2">
                <div className="grid grid-cols-2 gap-2">
                  <RateField k="jdInbound" label="Inbound RM" unit="rm" aria="JD inbound rm" />
                  <RateField k="jdOutbound" label="Pick and pack RM" unit="rm" aria="JD pick and pack rm" />
                  <RateField k="jdPackaging" label="Packaging RM" unit="rm" aria="JD packaging rm" />
                  <RateField k="jdPeak" label="Peak season, Oct to Dec %" unit="pct" aria="JD peak season, oct to dec %" />
                  <RateField k="jdStoragePerCbmDay" label="Storage RM / CBM / day" unit="rm" aria="JD storage per CBM per day in RM" />
                  <RateField k="jdDays" label="Days in storage" unit="num" aria="Days in storage" numeric />
                </div>
                <span className="block text-xs text-muted">Item as JD stores it, L × W × H (cm): storage is billed on this (the carton when empty)</span>
                <div className="grid grid-cols-3 gap-2">
                  {(['sl', 'sw', 'sh'] as const).map((k, i) => (
                    <ClearInput
                      key={k}
                      value={f[k]}
                      inputMode="decimal"
                      placeholder={[f.l, f.w, f.h][i] || k.slice(1).toUpperCase()}
                      label={`Stored item ${k === 'sl' ? 'length' : k === 'sw' ? 'width' : 'height'} in cm`}
                      onValue={(v) => set(k, v)}
                      clear="never"
                      compact
                    />
                  ))}
                </div>
                <p className="text-xs text-faint">
                  From JD's November bill: inspection sits inside the inbound fee and there is no sorting charge. Set peak season to 0
                  from January to September.{' '}
                  {f.sstOn ? `JD adds ${rate(MY_RATES.jdSst)} SST to every fee and to the cartons; it is included here.` : 'No SST is added.'}
                </p>
                {costs?.warehouse && costs.warehouse.cbm > 0 && (
                  <p className="text-xs text-faint">
                    Stored size {+costs.warehouse.cbm.toFixed(4)} CBM · storage {rm(costs.warehouse.storage)} for {MY_RATES.jdDays} days
                  </p>
                )}
                {costs?.warehouse && costs.warehouse.cbm === 0 && <p className="text-xs text-warn">Type the carton or stored size to add storage.</p>}
              </div>
            )}
          </Fold>
          <Fold title="Freight and import" hint={`CN¥${MY_RATES.freightCnyPerCbm} per CBM · RM${+MY_RATES.myrPerSgd.toFixed(4)} per S$1`}>
            <div className="grid grid-cols-2 gap-2">
              <Field label="Freight RM">
                <ClearInput value={f.freight} inputMode="decimal" placeholder="by size" onValue={(v) => set('freight', v)} label="Freight to Malaysia per item in RM" clear="focus" />
              </Field>
              <RateField k="freightCnyPerCbm" label="Sea freight CN¥ / CBM" unit="num" aria="Sea freight in CNY per CBM" />
              <Field label="Sales tax at import" suffix="%">
                <ClearInput value={f.importTax} inputMode="decimal" placeholder="0" onValue={(v) => set('importTax', v)} label="Malaysian sales tax at import in percent" suffix clear="focus" />
              </Field>
              <Field label="Import duty" suffix="%">
                <ClearInput value={f.importDuty} inputMode="decimal" placeholder="0" onValue={(v) => set('importDuty', v)} label="Import duty in percent" suffix clear="focus" />
              </Field>
              <RateField k="myrPerSgd" label="RM per S$1" unit="num" aria="Ringgit per Singapore dollar" />
            </div>
            <p className="text-xs text-faint">
              Freight is CN¥{MY_RATES.freightCnyPerCbm} per CBM of carton, China to Malaysia, all inclusive. Leave import tax and duty at 0
              unless your freight stops covering them: customs charges {rate(MY_RATES.importTaxRef)} sales tax on wall art, and duty is 0%
              with a Form E ({rate(MY_RATES.importDutyRef)} without).
            </p>
          </Fold>
          <div className="border-t border-line pt-2 text-sm">
            <Row label={f.agentFee ? `Cost + ${rate(MY_RATES.agent)} agent` : 'Cost, no agent fee'} value={costs ? rm(costs.base) : '-'} />
            <Row label="Freight to Malaysia" value={costs ? rm(costs.freight) : '-'} />
            {costs && costs.importTax > 0 && <Row label="Import duty + sales tax" value={rm(costs.importTax)} />}
            <Row label={f.jdOn && f.sstOn ? 'Carton + padding, with SST' : 'Carton + padding'} value={costs ? rm(costs.carton) : '-'} />
            {costs?.warehouse && (
              <Row
                label={`JD warehouse, ${MY_RATES.jdDays} days${f.sstOn ? ' + SST' : ''}`}
                value={rm(costs.warehouse.handling + costs.warehouse.storage + (f.sstOn ? costs.warehouse.sst : 0))}
              />
            )}
            {costs && costs.returns > 0 && <Row label="Returns we pay for (per order)" value={rm(costs.returns)} />}
            <Row label={f.freeShipping ? 'Shipping (free shipping)' : 'Shipping (buyer pays)'} value={costs ? rm(costs.sellerShipping) : '-'} />
            <Row label="Platform support fee" value={rm(fees.platformFee)} />
            {costs && (
              <div className="mt-1 flex items-baseline justify-between gap-3 border-t border-line pt-2">
                <span className="font-semibold text-fg">Cost to cover</span>
                <span className="font-bold tabular-nums text-fg">{rm(costs.fixed)}</span>
              </div>
            )}
          </div>
        </section>
        <AdjustRates edited={edited.length} />
      </div>

      <HowWorked>
        Rates from the Profit Calculator sheet's Settings - MY tab{edited.length ? `, with ${edited.length} typed over on this device` : ''}.
        TikTok Shop MY fees as quoted with {rate(MY_RATES.feeSst)} SST: commission {rate(MY_RATES.commissionNonBxp)} (Home Decor, the
        nearest category to wall art; {rate(MY_RATES.commissionBxp)} with the Bonus Extra Programme plus its {rate(MY_RATES.bxp)} fee),
        transaction {rate(MY_RATES.transaction)} (on price plus buyer-paid shipping), platform support fee RM{MY_RATES.platformFee} an order
        (kept by TikTok even on returns), {rate(MY_RATES.shippingSst)} SST on shipping. With SST off, the sums take the SST out of
        TikTok's fees and add none on shipping or JD. An affiliate's commission is one % of the sale (Streamer, TAP or TSP), on top of
        Isis's. Not in the sums: TikTok PayLater orders and campaign days for the Bonus Extra Programme. Shipping is billed on whole
        kilos, at least {MY_RATES.minKg} kg; the fee itself is J&T's public counter price, not TikTok's own rate card, so treat it as an
        estimate until it is checked against Seller Center. JD fees and carton prices come from JD's November 2026 bill and its 10 Dec
        2026 consumables pricing. Freight is CN¥{MY_RATES.freightCnyPerCbm} per CBM landed. Prices round up to the next ringgit. Typed
        figures stay on this device.
      </HowWorked>
    </div>
  )
}

type Unit = 'pct' | 'rm' | 'num'

const fmtRate = (v: number, unit: Unit) => String(+(unit === 'pct' ? v * 100 : v).toFixed(4))

/**
 * One rate, prefilled from Settings - MY and typed over on this device. An
 * edited rate says so, shows the sheet's figure, and has its own reset.
 */
function RateField({ k, label, unit, aria, numeric }: { k: MyOverrideKey; label: string; unit: Unit; aria?: string; numeric?: boolean }) {
  useMyOverrides()
  const [text, setText] = useState<string | null>(null)
  const sheet = mySheetValue(k)
  const value = myRateValue(k)
  const edited = Math.abs(value - sheet) > 1e-9
  const name = aria ?? label
  return (
    <div className="block min-w-0" data-rate={k} data-edited={edited ? 'true' : 'false'}>
      <span className="flex flex-wrap items-center gap-x-1.5 text-xs text-muted mb-1">
        <span className="min-w-0">{label}</span>
        {edited && <span className="rounded-full bg-warn-tint text-warn px-1.5 text-[10px] font-semibold uppercase tracking-wide">edited</span>}
      </span>
      <span className="relative block">
        <input
          value={text ?? fmtRate(value, unit)}
          placeholder={fmtRate(sheet, unit)}
          inputMode={numeric ? 'numeric' : 'decimal'}
          aria-label={name}
          onFocus={(e) => {
            setText(fmtRate(value, unit))
            e.target.select()
          }}
          onBlur={() => setText(null)}
          onChange={(e) => {
            const t = e.target.value
            setText(t)
            if (t.trim() === '') return setMyOverride(k, null)
            const n = num(t)
            if (n != null && n >= 0) setMyOverride(k, unit === 'pct' ? n / 100 : n)
          }}
          className={`w-full min-w-0 h-11 pl-3 ${edited ? 'pr-11' : 'pr-3'} rounded-lg bg-sunken border ${edited ? 'border-warn-line' : 'border-line'} text-fg tabular-nums outline-none focus:border-accent placeholder:text-ghost`}
        />
        {edited && (
          <button
            type="button"
            aria-label={`Reset ${name} to Settings - MY`}
            title={`Settings - MY: ${fmtRate(sheet, unit)}`}
            onPointerDown={(e) => e.preventDefault()}
            onClick={() => {
              setText(null)
              setMyOverride(k, null)
            }}
            className="absolute top-0 right-0 h-11 w-11 flex items-center justify-center text-warn text-base"
          >
            ↺
          </button>
        )}
      </span>
      {edited && (
        <span className="block mt-0.5 text-[10px] text-faint">
          Sheet: {fmtRate(sheet, unit)}
          {unit === 'pct' ? '%' : ''}
        </span>
      )}
    </div>
  )
}

/** Every rate the Malaysia sums use, in groups, each prefilled from Settings - MY. */
const RATE_GROUPS: [title: string, rows: [k: MyOverrideKey, label: string, unit: Unit][]][] = [
  [
    'Currency',
    [
      ['myrPerSgd', 'RM per S$1', 'num'],
      ['cnyPerSgd', 'CN¥ per S$1 (Settings tab)', 'num'],
      ['usdToSgd', 'S$ per US$1 (Settings tab)', 'num'],
    ],
  ],
  [
    'Margin, agent, returns',
    [
      ['target', 'Target net margin %', 'pct'],
      ['agent', 'Sourcing agent fee %', 'pct'],
      ['returnsDefault', 'Default returns we pay for %', 'pct'],
    ],
  ],
  [
    'Isis and affiliates',
    [
      ['agency', 'Isis commission %', 'pct'],
      ['affStreamer', 'Streamer %', 'pct'],
      ['affTap', 'TAP %', 'pct'],
      ['affTsp', 'TSP %', 'pct'],
    ],
  ],
  [
    'TikTok fees (SST included)',
    [
      ['commissionNonBxp', 'Commission, non-BXP %', 'pct'],
      ['commissionBxp', 'Commission, BXP %', 'pct'],
      ['bxp', 'BXP fee %', 'pct'],
      ['transaction', 'Transaction fee %', 'pct'],
      ['platformFee', 'Platform support fee RM', 'rm'],
      ['feeSst', 'SST in TikTok fees %', 'pct'],
      ['shippingSst', 'SST on shipping %', 'pct'],
    ],
  ],
  [
    'J&T shipping card (RM before SST)',
    [
      ['jntWest3', 'Peninsular, up to 3 kg', 'rm'],
      ['jntWest4', 'Peninsular, 4 kg', 'rm'],
      ['jntWestPerKg', 'Peninsular, each kg above 4', 'rm'],
      ['jntWestEast1', 'To Sabah / Sarawak, first kg', 'rm'],
      ['jntEast1', 'Within East, first kg', 'rm'],
      ['jntEastPerHalfKg', 'East, each 0.5 kg after', 'rm'],
    ],
  ],
  [
    'Parcel rules',
    [
      ['volumetricDivisor', 'Size weight divisor', 'num'],
      ['minKg', 'Minimum billed kg', 'num'],
      ['bulkyKg', 'Standard parcel limit kg', 'num'],
      ['maxSideCm', 'Max side cm', 'num'],
      ['maxSumCm', 'Max L + W + H cm', 'num'],
    ],
  ],
  ['Freight', [['freightCnyPerCbm', 'Sea freight CN¥ per CBM', 'num']]],
  [
    'JD warehouse (RM before SST)',
    [
      ['jdInbound', 'Inbound per piece', 'rm'],
      ['jdOutbound', 'Pick and pack per piece', 'rm'],
      ['jdPackaging', 'Packaging per piece', 'rm'],
      ['jdStoragePerCbmDay', 'Storage per CBM a day', 'rm'],
      ['jdDays', 'Days in storage', 'num'],
      ['jdPeak', 'Peak season, share of storage %', 'pct'],
      ['jdReturnInspect', 'Return inspect per piece', 'rm'],
      ['jdSst', 'JD SST %', 'pct'],
    ],
  ],
  [
    'Carton + padding by size preset (RM)',
    PAINTING_SIZES.map((s) => [`size${s.name.replace('×', 'x')}_carton` as MyOverrideKey, s.name, 'rm'] as [MyOverrideKey, string, Unit]),
  ],
]

function AdjustRates({ edited }: { edited: number }) {
  return (
    <section className="bg-raised border border-line2 rounded-xl p-1" aria-label="Adjust rates">
      <Fold title="Adjust rates" hint={edited ? `${edited} edited · this device only` : 'from Settings - MY'}>
        <p className="text-xs text-faint">
          Every rate opens at the Settings - MY figure. Type over any of them to price something else (a storage box, another storage
          rate, another carton price). Your figures stay on this device only and never change the sheet; rates you leave alone keep
          following the sheet.
        </p>
        {RATE_GROUPS.map(([title, rows]) => (
          <div key={title} className="space-y-2">
            <p className="text-[11px] font-semibold tracking-wide uppercase text-muted">{title}</p>
            <div className="grid grid-cols-1 min-[360px]:grid-cols-2 gap-2">
              {rows.map(([k, label, unit]) => (
                <RateField key={k} k={k} label={label} unit={unit} aria={`${label} (adjust rates)`} />
              ))}
            </div>
          </div>
        ))}
        <button
          type="button"
          onClick={resetMyOverrides}
          disabled={!edited}
          className="w-full min-h-11 rounded-lg border border-line bg-sunken text-sm font-semibold text-fg disabled:opacity-40"
        >
          Reset all to Settings - MY
        </button>
      </Fold>
    </section>
  )
}

function MyRatesLine({ my }: { my: MyRatesState }) {
  const chip =
    my.source === 'builtin'
      ? 'Built-in rates: sheet not reached'
      : my.source === 'default'
        ? 'Some rates built-in'
        : my.source === 'cache'
          ? 'Some rates held over'
          : my.source === 'stored'
            ? 'Saved copy, refreshing'
            : ''
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 min-w-0 text-[11px] text-muted" aria-label="Malaysia rates source" data-rates-source={my.source}>
      <span className="min-w-0">Rates from the sheet's Settings - MY tab</span>
      {chip && (
        <span className="shrink-0 rounded-full border border-warn-line bg-warn-tint text-warn px-2 py-0.5 font-semibold" title={my.warnings.join('\n') || undefined}>
          {chip}
        </span>
      )}
    </div>
  )
}

const VERDICT = {
  ok: ['OK to sell', 'bg-ok-tint text-ok'],
  thin: ['Under target', 'bg-warn-tint text-warn'],
  loss: ['Loss', 'bg-bad-tint text-bad'],
} as const

function MyResult({ title, price, costs, affiliate }: { title: string; price: number; costs: MyCosts; affiliate: boolean }) {
  const net = myBreakdown(price, costs, affiliate).net
  const margin = net / price
  const goal = MY_RATES.target
  const [word, chip] = VERDICT[net < 0 ? 'loss' : margin + 1e-9 < goal ? 'thin' : 'ok']
  const target = myListPrice(costs, goal, affiliate)
  const tone = affiliate ? 'aff' : 'host'
  return (
    <section className={`min-w-0 rounded-xl border bg-raised p-3 ${affiliate ? 'border-aff' : 'border-host'} flex items-center gap-3`} aria-label={title}>
      <MarginRing margin={margin} target={goal} tone={net < 0 ? 'bad' : tone} />
      <div className="min-w-0 flex-1">
        <p className={`text-[11px] font-bold tracking-wider uppercase leading-tight ${affiliate ? 'text-aff' : 'text-host'}`}>{title}</p>
        <p className={`mt-0.5 text-lg sm:text-2xl font-bold tabular-nums truncate ${net < 0 ? 'text-bad' : 'text-fg'}`}>{rm(net)}</p>
        <p className="text-xs text-faint">net profit per item · {pct(margin)}</p>
        {target != null && target !== price && (
          <p className="text-xs text-faint">
            {rm(Math.abs(target - price), 0)} {price < target ? 'under' : 'over'} the {myTargetLabel()} price of {rm(target, 0)}
          </p>
        )}
      </div>
      <span className={`self-start shrink-0 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold ${chip}`}>{word}</span>
    </section>
  )
}

function MyBreakdownCard({ price, input, costs }: { price: number; input: MyInput; costs: MyCosts }) {
  return (
    <section className="order-4 min-w-0 md:col-start-2 md:row-start-3 bg-raised border border-line2 rounded-xl px-3 py-1 text-sm" aria-label="Where the ringgit goes">
      <p className="pt-2 text-xs font-semibold tracking-wide text-muted uppercase">Where the ringgit goes</p>
      <BreakdownDetails b={myPriceBreakdown(price, input, costs)} money={(v) => rm(v)} />
    </section>
  )
}
