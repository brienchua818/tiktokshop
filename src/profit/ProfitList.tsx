import { useMemo, useRef, useState } from 'react'
import {
  FIELD_LABELS,
  findHeader,
  guessCurrency,
  guessMapping,
  guessUnit,
  mySettingsText,
  priceMy,
  priceSg,
  readItems,
  sgSettingsText,
  summarise,
  toCsv,
  type FieldKey,
  type Mapping,
  type MySettings,
  type Result,
  type SgSettings,
} from './list'
import { parseDelimited, readSheetFile, type Grid } from './sheet'
import { RATES, pctText, targetLabel } from './calc'
import { myTargetLabel } from './calc-my'
import { useRates } from './rates'
import { loadMyFields, myInputOf } from './ProfitMY'
import type { SgFields } from './Profit'
import { BreakdownDetails, Fold, Segmented } from './ui'

/**
 * Profit, whole list: upload or paste a supplier's SKU list and see every
 * row's cost, break-even and target prices at once, with warnings, then download
 * it back as the supplier's sheet with the answers added on the right.
 *
 * Brien, 13 Dec 2026, pointing at his Manu furniture list. The maths is the
 * one-item calculator's, with the settings saved there (currency, agent fee,
 * delivery, JD, BXP, agency and so on), so the two never disagree. The list
 * is read on the phone and kept on this device only.
 */

const KEY = 'tikshop.profit.list'
type Cur = 'USD' | 'CNY' | 'SGD' | 'MYR'
type Saved = { name: string; grid: Grid; map?: Mapping; unit?: 'cm' | 'in'; currency?: Cur }

function loadList(): Saved | null {
  try {
    const raw = localStorage.getItem(KEY)
    if (!raw) return null
    const s = JSON.parse(raw) as Saved
    return Array.isArray(s.grid) ? s : null
  } catch {
    return null
  }
}

function saveList(s: Saved | null) {
  try {
    if (s) localStorage.setItem(KEY, JSON.stringify(s))
    else localStorage.removeItem(KEY)
  } catch {
    /* too big for this phone's storage: the list still shows, it is just not kept */
  }
}

type Sort = 'sheet' | 'cost' | 'host' | 'margin'

export default function ProfitList({ market, loadSg }: { market: 'sg' | 'my'; loadSg: () => SgFields }) {
  // The sheet's rates (target included) arrive after the first paint: re-price and re-label then.
  const rs = useRates()
  const saved = useMemo(loadList, [])
  const [list, setList] = useState<Saved | null>(saved)
  const [error, setError] = useState('')
  const [pasting, setPasting] = useState(false)
  const [pasteText, setPasteText] = useState('')
  const [sort, setSort] = useState<Sort>('sheet')
  const [onlyFlagged, setOnlyFlagged] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)

  const sgFields = useMemo(loadSg, [loadSg])
  const myFields = useMemo(loadMyFields, [])

  const header = useMemo(() => (list ? findHeader(list.grid) : null), [list?.grid]) // eslint-disable-line react-hooks/exhaustive-deps
  const map = useMemo(() => (header ? { ...guessMapping(header.labels), ...(list?.map ?? {}) } : null), [header, list?.map])
  const unit = list?.unit ?? (list && header && map ? guessUnit(list.grid, header, map) : 'cm')
  const guessedCur = list && header && map ? guessCurrency(list.grid, header, map) : null
  const fallbackCur: Cur = market === 'sg' ? sgFields.currency : myFields.currency
  let currency: Cur = list?.currency ?? guessedCur ?? fallbackCur
  if (market === 'sg' && currency === 'MYR') currency = fallbackCur

  const sg: SgSettings = {
    currency: currency === 'MYR' ? 'SGD' : currency,
    delivery: sgFields.delivery,
    freeDelivery: sgFields.freeDelivery,
    agentFee: sgFields.sourcingAgent,
  }
  const myInput = myInputOf(myFields)
  const my: MySettings = { ...myInput, currency }

  const { results, skipped } = useMemo(() => {
    if (!list || !header || !map) return { results: [] as Result[], skipped: 0 }
    const { items, skipped } = readItems(list.grid, header, map, unit)
    return { results: items.map((it) => (market === 'sg' ? priceSg(it, sg) : priceMy(it, my))), skipped }
  }, [list, header, map, unit, market, rs, JSON.stringify(sg), JSON.stringify(my)]) // eslint-disable-line react-hooks/exhaustive-deps

  const summary = summarise(results)
  const shown = useMemo(() => {
    const r = onlyFlagged ? results.filter((x) => x.flags.length) : [...results]
    const by = (f: (x: Result) => number | null, desc = false) =>
      r.sort((a, b) => {
        const [x, y] = [f(a), f(b)]
        if (x == null) return y == null ? 0 : 1
        if (y == null) return -1
        return desc ? y - x : x - y
      })
    if (sort === 'cost') by((x) => x.cost, true)
    if (sort === 'host') by((x) => x.host, true)
    // Margin as the list's own price makes it (affiliate selling in Singapore, after Isis in Malaysia).
    if (sort === 'margin')
      by((x) => {
        const net = x.netAff ?? x.netHost
        const mark = x.aff ?? x.host
        return x.item.price && net != null ? net / x.item.price : x.cost && mark ? -mark / x.cost : null
      })
    return r
  }, [results, sort, onlyFlagged])

  const sym = market === 'sg' ? 'S$' : 'RM'
  const fmt = (v: number | null, dp = market === 'sg' ? 2 : 0) =>
    v == null ? 'n/a' : (v < 0 ? '-' : '') + sym + Math.abs(v).toLocaleString('en-SG', { minimumFractionDigits: dp, maximumFractionDigits: dp })
  const settingsLines = market === 'sg' ? sgSettingsText(sg) : mySettingsText(my)

  function take(name: string, grid: Grid) {
    const rows = grid.filter((r) => r.some((v) => v))
    if (rows.length < 2 || !findHeader(grid)) {
      setError('No table found: the list needs a heading row (such as Description, Price, CBM) and products under it.')
      return
    }
    setError('')
    const next = { name, grid }
    setList(next)
    saveList(next)
  }
  async function onFile(file: File) {
    try {
      take(file.name, await readSheetFile(file.name, await file.arrayBuffer()))
    } catch (e) {
      setError(
        e instanceof Error && e.message === 'old-xls'
          ? 'This is an old Excel file (.xls). Open it in Excel or Google Sheets and save it as .xlsx or CSV, then upload again.'
          : 'This file could not be read. Upload an Excel (.xlsx) or CSV file, or paste the cells instead.',
      )
    }
  }
  function update(change: Partial<Saved>) {
    if (!list) return
    const next = { ...list, ...change }
    setList(next)
    saveList(next)
  }
  function download() {
    if (!header) return
    const csv = toCsv(header, results, sym, settingsLines, market === 'my' && !(my.affiliateRate > 0))
    const url = URL.createObjectURL(new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' }))
    const a = document.createElement('a')
    a.href = url
    a.download = `${list?.name.replace(/\.[^.]+$/, '') || 'SKU list'} - priced ${market === 'sg' ? 'SG' : 'MY'}.csv`
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 2000)
  }

  return (
    <div className="flex flex-col gap-3 pb-2">
      <section className="bg-raised border border-line2 rounded-xl p-3 space-y-3" aria-label="SKU list">
        <p className="text-xs font-semibold tracking-wide text-muted uppercase truncate">{list ? list.name : 'Supplier SKU list'}</p>
          <input
            ref={fileRef}
            type="file"
            accept=".xlsx,.csv,.tsv,.txt,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv"
            className="hidden"
            aria-label="Upload a SKU list"
            onChange={(e) => {
              const file = e.target.files?.[0]
              if (file) void onFile(file)
              e.target.value = ''
            }}
          />
        <div className={`grid gap-2 ${list ? 'grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]' : 'grid-cols-2'}`}>
          <button type="button" onClick={() => fileRef.current?.click()} className="min-h-11 px-3 rounded-lg bg-accent text-white text-sm font-semibold">
            {list ? 'Upload' : 'Upload Excel or CSV'}
          </button>
          <button
            type="button"
            aria-pressed={pasting}
            onClick={() => setPasting(!pasting)}
            className="min-h-11 px-3 rounded-lg border border-line bg-sunken text-fg text-sm aria-pressed:bg-chip2"
          >
            Paste cells
          </button>
          {list && (
            <button
              type="button"
              onClick={() => {
                setList(null)
                saveList(null)
              }}
              className="min-h-11 px-3 rounded-lg border border-line bg-sunken text-faint text-sm"
            >
              Clear
            </button>
          )}
        </div>
        {pasting && (
          <div className="space-y-2">
            <textarea
              value={pasteText}
              onChange={(e) => setPasteText(e.target.value)}
              rows={5}
              aria-label="Cells pasted from Google Sheets or Excel"
              placeholder="Copy the table in Google Sheets or Excel, heading row included, and paste it here"
              className="w-full rounded-lg bg-sunken border border-line p-2 text-sm text-fg outline-none focus:border-accent placeholder:text-ghost"
            />
            <button
              type="button"
              disabled={!pasteText.trim()}
              onClick={() => {
                take('Pasted list', parseDelimited(pasteText))
                setPasting(false)
              }}
              className="min-h-11 px-3 rounded-lg bg-accent text-white text-sm font-semibold disabled:opacity-40"
            >
              Read the pasted cells
            </button>
          </div>
        )}
        {error && <p className="text-sm text-bad">{error}</p>}
        {!list && !error && (
          <ol className="space-y-1.5 text-sm text-fg2">
            {[
              'Upload the supplier price list (Excel or CSV), or copy the table in Google Sheets and paste the cells.',
              'Check the columns read: name, cost and size are found from the headings, and you can change them.',
              `Every row is priced with the ${market === 'sg' ? 'Singapore' : 'Malaysia'} One item settings. The list stays on this phone.`,
            ].map((t, i) => (
              <li key={i} className="flex gap-2">
                <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-sunken border border-line2 text-[11px] font-semibold text-muted">
                  {i + 1}
                </span>
                <span className="min-w-0">{t}</span>
              </li>
            ))}
          </ol>
        )}
        {list && header && map && (
          <details className="text-sm">
            <summary className="min-h-11 flex items-center cursor-pointer text-fg2">
              Columns read: {(['name', 'cost', 'cbm', 'kg', 'l', 'price'] as FieldKey[]).filter((k) => map[k] >= 0).map((k) => FIELD_LABELS[k].toLowerCase()).join(', ') || 'none'} · tap to change
            </summary>
            <div className="grid grid-cols-2 gap-2 pt-2">
              {(Object.keys(FIELD_LABELS) as FieldKey[]).map((k) => (
                <label key={k} className="block min-w-0">
                  <span className="block text-xs text-muted mb-1">{FIELD_LABELS[k]}</span>
                  <select
                    value={map[k]}
                    onChange={(e) => update({ map: { ...map, [k]: Number(e.target.value) } })}
                    className="w-full h-11 px-2 rounded-lg bg-sunken border border-line text-fg text-sm"
                  >
                    <option value={-1}>Not in the list</option>
                    {header.labels.map((l, c) => (
                      <option key={c} value={c}>
                        {colName(c)} · {l || '(no heading)'}
                      </option>
                    ))}
                  </select>
                </label>
              ))}
            </div>
            <div className="grid grid-cols-2 gap-2 pt-2">
              <Segmented label="Sizes in" value={unit} options={[['cm', 'cm'], ['in', 'inches']]} onPick={(v) => update({ unit: v as 'cm' | 'in' })} />
              <Segmented
                label="Costs in"
                value={currency}
                options={(market === 'sg' ? ['USD', 'CNY', 'SGD'] : ['CNY', 'USD', 'SGD', 'MYR']).map((c) => [c, c])}
                onPick={(v) => update({ currency: v as Cur })}
              />
            </div>
          </details>
        )}
      </section>

      {list && header && (
        <>
          <section className="bg-raised border border-line2 rounded-xl p-3 space-y-2" aria-label="List summary">
            <div className="grid grid-cols-3 gap-2 text-center">
              <Stat label="Products" value={String(summary.items)} />
              <Stat label="Priced" value={String(summary.priced)} />
              <Stat label="Warnings" value={String(summary.flagged)} tone={summary.flagged ? 'text-warn' : undefined} />
            </div>
            {summary.ok + summary.thin + summary.loss > 0 && (
              <p className="text-sm text-fg2">
                At your own prices, {market === 'sg' ? 'affiliate selling' : "after Isis's cut"}: {summary.ok} {makesTarget(market)}, {summary.thin} make less, {summary.loss} lose money.
              </p>
            )}
            {skipped > 0 && <p className="text-xs text-faint">{skipped} rows under the table (notes, totals, terms) were left out.</p>}
            {summary.ok + summary.thin + summary.loss > 0 && (
              <div className="flex h-2 overflow-hidden rounded-full bg-sunken" aria-hidden="true">
                <span className="bg-zone-good" style={{ flexGrow: summary.ok }} />
                <span className="bg-zone-thin" style={{ flexGrow: summary.thin }} />
                <span className="bg-zone-loss" style={{ flexGrow: summary.loss }} />
              </div>
            )}
            <Fold title="Settings used" hint="from One item">
              <ul className="text-xs text-faint list-disc pl-4">
                {settingsLines.map((l) => (
                  <li key={l}>{l}</li>
                ))}
                <li>Change these in One item; this list follows them.</li>
              </ul>
            </Fold>
            <Segmented
              label="Sort"
              value={sort}
              options={[['sheet', 'Sheet'], ['cost', 'Cost'], ['host', 'Price'], ['margin', 'Margin']]}
              onPick={(v) => setSort(v as Sort)}
            />
            <div className="grid grid-cols-[auto_minmax(0,1fr)] gap-2 items-end">
              <button
                type="button"
                aria-pressed={onlyFlagged}
                onClick={() => setOnlyFlagged(!onlyFlagged)}
                className="min-h-11 px-3 rounded-lg border border-line bg-sunken text-sm text-fg aria-pressed:bg-chip2"
              >
                Warnings only
              </button>
              <button type="button" onClick={download} className="min-h-11 min-w-0 rounded-lg border border-line bg-sunken text-fg text-sm font-semibold truncate px-3">
                Download CSV
              </button>
            </div>
          </section>

          <div className="grid gap-2 md:grid-cols-2" aria-label="Products">
            {shown.map((r) => (
              <ItemCard key={r.item.sheetRow} r={r} fmt={fmt} />
            ))}
            {shown.length === 0 && (
              <p className="text-sm text-faint px-1">{onlyFlagged ? 'No products have warnings.' : 'No products were read from this list.'}</p>
            )}
          </div>
        </>
      )}
    </div>
  )
}

function colName(c: number): string {
  let s = ''
  for (let n = c + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s
  return s
}

function Stat({ label, value, tone }: { label: string; value: string; tone?: string }) {
  return (
    <div className="rounded-lg bg-sunken border border-line2 py-1.5">
      <span className={`block text-lg font-bold tabular-nums ${tone ?? 'text-fg'}`}>{value}</span>
      <span className="block text-[11px] text-faint">{label}</span>
    </div>
  )
}

/**
 * "make 35% or more", from the market's live target. Singapore's two bands,
 * when the sheet sets them apart, are both named: "make their target (40%,
 * 30% under S$100)".
 */
function makesTarget(market: 'sg' | 'my'): string {
  if (market === 'my') return `make ${myTargetLabel()} or more`
  if (RATES.target === RATES.targetLow) return `make ${targetLabel()} or more`
  return `make their target (${pctText(RATES.target)}, ${pctText(RATES.targetLow)} under S$100)`
}

/** The verdict tag, against the target the row's own price is held to: "35%+", "Under 30%", "Loss". */
const VERDICT = {
  ok: [(t: string) => `${t}+`, 'bg-ok-tint text-ok'],
  thin: [(t: string) => `Under ${t}`, 'bg-warn-tint text-warn'],
  loss: [() => 'Loss', 'bg-bad-tint text-bad'],
} as const

function ItemCard({ r, fmt }: { r: Result; fmt: (v: number | null, dp?: number) => string }) {
  const { item } = r
  const title = item.name || item.sku || `Row ${item.sheetRow}`
  const p = item.price
  // Malaysia has one price per painting (Isis runs every sale), so no affiliate figures.
  const single = r.aff == null && r.affEven == null
  return (
    <section className="min-w-0 rounded-xl border border-line2 bg-raised p-3 space-y-2" aria-label={title}>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-sm font-semibold text-fg truncate">{title}</p>
          <p className="text-[11px] text-faint truncate">
            Row {item.sheetRow}
            {item.sku && item.name ? ` · ${item.sku}` : ''}
            {item.qty != null ? ` · qty ${item.qty}` : ''}
            {r.cost != null ? ` · cost to cover ${fmt(r.cost, 2)}` : ''}
          </p>
        </div>
        {r.verdict && <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold ${VERDICT[r.verdict][1]}`}>{VERDICT[r.verdict][0](r.targets.verdict)}</span>}
      </div>
      {r.host != null || r.hostEven != null ? (
        <div className={`grid ${single ? 'grid-cols-2' : 'grid-cols-4'} gap-1 text-center tabular-nums`}>
          {(single
            ? ([
                ['Break-even', r.hostEven, 'text-bad'],
                [`${r.targets.host} net profit`, r.host, 'text-host'],
              ] as const)
            : ([
                ['Host even', r.hostEven, 'text-bad'],
                [`Host ${r.targets.host}`, r.host, 'text-host'],
                ['Aff. even', r.affEven, 'text-bad'],
                [`Aff. ${r.targets.aff}`, r.aff, 'text-aff'],
              ] as const)
          ).map(([label, v, tone]) => (
            <div key={label} className="rounded-lg bg-sunken py-1 min-w-0">
              <span className="block text-[10px] text-faint truncate">{label}</span>
              <span className={`block text-sm font-bold truncate ${tone}`}>{fmt(v, v != null && v >= 100 ? 0 : undefined)}</span>
            </div>
          ))}
        </div>
      ) : null}
      {single && p != null && r.netHost != null && (
        <p className="text-xs text-fg2">
          At your {fmt(p)}: net {fmt(r.netHost)} ({((r.netHost / p) * 100).toFixed(1)}%) after Isis
        </p>
      )}
      {p != null && r.netAff != null && r.netHost != null && (
        <p className="text-xs text-fg2">
          At your {fmt(p)}: we host {fmt(r.netHost)} ({((r.netHost / p) * 100).toFixed(1)}%), affiliate {fmt(r.netAff)} ({((r.netAff / p) * 100).toFixed(1)}%)
        </p>
      )}
      {r.explain && <ItemBreakdown r={r} single={single} fmt={fmt} />}
      {r.flags.length > 0 && (
        <ul className="flex flex-wrap gap-1">
          {r.flags.map((f) => (
            <li key={f.text} className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${f.tone === 'bad' ? 'bg-bad-tint text-bad' : 'bg-warn-tint text-warn'}`}>
              {f.text}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

/**
 * Brien, 13 Dec 2026: the line-by-line breakdown for each product, a tap away,
 * at whichever of its prices he wants to look at.
 */
function ItemBreakdown({ r, single, fmt }: { r: Result; single: boolean; fmt: (v: number | null, dp?: number) => string }) {
  const p = r.item.price
  const all: [string, number | null, boolean][] =
    single
      ? [
          ['Your price', p, false],
          [`${r.targets.host} price`, r.host, false],
          ['Break-even', r.hostEven, false],
        ]
      : [
          ['Your price, affiliate', p, true],
          ['Your price, we host', p, false],
          [`Host ${r.targets.host}`, r.host, false],
          [`Affiliate ${r.targets.aff}`, r.aff, true],
          ['Host even', r.hostEven, false],
          ['Affiliate even', r.affEven, true],
        ]
  const options = all.filter((o): o is [string, number, boolean] => o[1] != null && o[1] > 0)
  const [pick, setPick] = useState(0)
  const chosen = Math.min(pick, options.length - 1)
  const at = options[chosen]
  if (!at || !r.explain) return null
  const money = (v: number) => fmt(v, 2)
  return (
    <BreakdownDetails b={r.explain(at[1], at[2])} money={money}>
      {options.length > 1 && (
        <div className={`grid ${single ? 'grid-cols-3' : 'grid-cols-2'} gap-1`} role="group" aria-label="Breakdown at">
          {options.map(([label, v], i) => (
            <button
              key={label}
              type="button"
              aria-pressed={i === chosen}
              onClick={() => setPick(i)}
              className="min-h-11 min-w-0 px-2 py-1 rounded-lg border border-line2 bg-sunken text-left text-xs text-faint aria-pressed:bg-chip2 aria-pressed:text-fg aria-pressed:font-semibold"
            >
              {/* Wraps rather than cuts: "Break-even" and "Your price, affiliate" are wider than a third of a 320px phone. */}
              <span className="block leading-tight break-words">{label}</span>
              <span className="block tabular-nums">{fmt(v, 2)}</span>
            </button>
          ))}
        </div>
      )}
    </BreakdownDetails>
  )
}
