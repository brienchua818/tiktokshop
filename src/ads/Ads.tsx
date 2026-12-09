import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import Icon from '../ui/Icon'
import { CheckedAge } from '../ui/CheckedAge'
import SpendChart from './Chart'
import { CampaignSheet, ToggleSheet, TopUpSheet } from './sheets'
import LiveSheet from './LiveSheet'
import {
  changeLog,
  loadDashboard,
  onChangeLog,
  PERIODS,
  RANGES,
  type AdsRange,
  type CampaignView,
  type ChangeEntry,
  type Dashboard,
  type FullSource,
  type ShopView,
} from './dashboard'
import { defaultWindow, loadLiveWindow, saveLiveWindow, windowLabel, type LiveWindow } from './window'
import { sharedMockAds } from './mock'
import { canControlAds } from './access'
import { money, pct, sgd, sgdShort, target, times } from './metrics'
import { LOW_BALANCE_DAYS } from './rules'
import { ADS_SHOPS, type AdsShopKey } from './types'

/**
 * Ads: GMV Max at a glance, for Brien (6 Dec 2026).
 *
 * A PROTOTYPE on test data. The TikTok ads developer app does not exist yet,
 * so every figure comes from mock.ts and every change only changes that
 * in-memory copy. The banner says so on screen, always.
 *
 * Admins only, Studio only (access.ts); the tab and route are absent
 * everywhere else, and this file is only loaded when the tab is shown.
 *
 * Layout: one column on a phone. From 700px (an iPad mini in portrait is
 * 744px, a phone on its side 850px) two: tiles and chart on the left;
 * campaigns, balances and the change log on the right. The campaigns become a
 * table only from `lg`, where the right column leaves the names room to read.
 */

type ShopPick = AdsShopKey | 'all'
const KEY = 'tikshop.ads'

function loadPick(): { shop: ShopPick; range: AdsRange; live: LiveWindow | null } {
  // Live comes back only with a recent window to show (window.ts); a live
  // window from days ago opens on Today instead.
  const live = loadLiveWindow(Date.now())
  try {
    const s = JSON.parse(localStorage.getItem(KEY) ?? '{}') as { shop?: string; range?: string }
    const shop = (['HZ', 'TM', 'PM', 'all'] as const).find((x) => x === s.shop) ?? 'all'
    const range = s.range === 'live' ? (live ? 'live' : 'today') : (RANGES.find((r) => r.id === s.range)?.id ?? '7d')
    return { shop, range, live }
  } catch {
    return { shop: 'all', range: '7d', live }
  }
}

/** Reads older than this show "Last checked" in the warning colour. */
const STALE_MS = 15 * 60_000

type Open = { kind: 'campaign' | 'toggle'; id: string } | { kind: 'topup'; shop: AdsShopKey } | null

export default function Ads({
  user,
  source = sharedMockAds(),
}: {
  user: { name?: string; email?: string; admin?: boolean }
  source?: FullSource
}) {
  const start = useRef(loadPick()).current
  const [shop, setShop] = useState<ShopPick>(start.shop)
  const [range, setRange] = useState<AdsRange>(start.range)
  // The Live window last applied (window.ts), and whether its sheet is open.
  const [live, setLive] = useState<LiveWindow | null>(start.live)
  const [liveOpen, setLiveOpen] = useState(false)
  // A source without hourly figures (none today; a real client before its
  // hourly report is wired) offers the whole-day periods only.
  const canLive = !!source.reportHourly && !!source.totalGmvBetween
  const [data, setData] = useState<Dashboard | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [open, setOpen] = useState<Open>(null)
  const log = useSyncExternalStore(onChangeLog, changeLog, changeLog)
  const control = canControlAds(user)
  const who = user.name || user.email || 'Someone'
  // Whose changes the log lists: this person's only (ChangeEntry.by).
  const by = user.email || user.name || ''
  const mine = log.filter((e) => e.by === by)
  const seq = useRef(0)

  const load = useCallback(async () => {
    const mine = ++seq.current
    setBusy(true)
    try {
      const d = await loadDashboard(source, shop === 'all' ? ADS_SHOPS.map((s) => s.key) : [shop], range, Date.now(), live ?? undefined)
      if (mine !== seq.current) return
      setData(d)
      setError('')
    } catch (e: unknown) {
      if (mine !== seq.current) return
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      if (mine === seq.current) setBusy(false)
    }
  }, [source, shop, range, live])

  useEffect(() => {
    void load()
    try {
      localStorage.setItem(KEY, JSON.stringify({ shop, range }))
    } catch {
      /* private mode: remembered for this visit only */
    }
  }, [load, shop, range])

  const close = useCallback(() => setOpen(null), [])
  const allCampaigns: CampaignView[] = data?.shops.flatMap((s) => s.campaigns) ?? []
  const shopCampaigns = (v: CampaignView) => data?.shops.find((s) => s.shop === v.shop)?.campaigns.map((x) => x.campaign) ?? []
  const openView = open && open.kind !== 'topup' ? allCampaigns.find((v) => v.campaign.campaign_id === open.id) : undefined
  const topUpShop = open?.kind === 'topup' ? data?.shops.find((s) => s.shop === open.shop) : undefined
  const title = shop === 'all' ? 'All shops' : (ADS_SHOPS.find((s) => s.key === shop)?.brand ?? shop)
  const liveLabel = live ? windowLabel(live, data?.range === 'live' ? data.checkedAt : Date.now()) : ''
  const rangeLabel = range === 'live' ? liveLabel : (RANGES.find((r) => r.id === range)?.label ?? '')
  const period = range === 'today' ? 'Today' : range === 'live' ? liveLabel : `Last ${rangeLabel}`
  const closeLive = useCallback(() => setLiveOpen(false), [])
  const applyLive = useCallback((w: LiveWindow) => {
    saveLiveWindow(w)
    setLive(w)
    setRange('live')
    setLiveOpen(false)
  }, [])
  const pickPeriod = (v: AdsRange) => (v === 'live' ? setLiveOpen(true) : setRange(v))

  return (
    <div className="space-y-3 pb-2">
      <div className="px-1 pt-1">
        <p className="font-mono text-xs tracking-[0.12em] text-muted uppercase truncate">Ads · GMV Max</p>
        <h1 className="mt-1.5 text-[34px] [@media(max-height:500px)]:text-2xl leading-[1.05] font-bold tracking-tight text-fg truncate">{title}</h1>
      </div>

      <p className="flex items-start gap-2 rounded-xl bg-warn-tint border border-warn-line px-3 py-2.5 text-sm text-warn" role="note">
        <Icon name="info" size={18} className="mt-0.5" />
        <span className="min-w-0">
          <strong className="font-semibold">Prototype — test data, not your real ads.</strong> Nothing here reaches TikTok yet; changes only change this
          test copy.
        </span>
      </p>

      <div className="space-y-2">
        {/* On a phone on its side (under 500px tall) the two pickers share a
            row, so the first figures are not pushed off the screen. */}
        <div className="flex flex-col gap-2 [@media(max-height:500px)]:flex-row">
          <Segments
            label="Shop"
            value={shop}
            options={[...ADS_SHOPS.map((s) => [s.key, s.key] as [ShopPick, string]), ['all', 'All']]}
            onPick={setShop}
          />
          <Segments
            label="Period"
            value={range}
            options={PERIODS.filter((p) => canLive || p.id !== 'live').map((p) => [p.id, p.label] as [AdsRange, string])}
            onPick={pickPeriod}
          />
        </div>
        {range === 'live' && live && (
          // The window being shown, in words; tap to change it.
          <button
            type="button"
            onClick={() => setLiveOpen(true)}
            aria-label={`${liveLabel}. Change the live window`}
            className="w-full min-h-11 flex items-center gap-2 rounded-xl bg-raised border border-line2 pl-3.5 pr-2 text-left"
          >
            <span className="h-2 w-2 rounded-full bg-accent shrink-0" aria-hidden="true" />
            <span className="flex-1 min-w-0 text-sm font-semibold text-fg truncate tabular-nums">{liveLabel}</span>
            <span className="text-sm text-accent shrink-0 inline-flex items-center gap-0.5">
              Change
              <Icon name="chevron-right" size={16} />
            </span>
          </button>
        )}
        <div className="flex items-center justify-between gap-2 px-1 min-h-11">
          {data ? (
            <CheckedAge at={data.checkedAt} warnAfterMs={STALE_MS} short={false} word="Last checked" title="When these figures were read" />
          ) : (
            <span className="text-xs text-faint">Not checked yet</span>
          )}
          <button
            type="button"
            onClick={() => void load()}
            disabled={busy}
            className="min-h-11 px-3 -mr-2 inline-flex items-center gap-1.5 rounded-lg text-sm text-fg2 disabled:opacity-50"
            aria-label="Refresh the ads figures"
          >
            <Icon name="refresh" size={18} className={busy ? 'animate-spin' : ''} />
            {busy ? 'Checking…' : 'Refresh'}
          </button>
        </div>
      </div>

      {error && (
        <p className="text-sm text-bad bg-bad-tint border border-bad-line rounded-lg px-4 py-2" role="alert">
          Could not read the ads figures. {error}
        </p>
      )}

      {!data ? (
        <p className="text-sm text-faint py-10 text-center">Loading…</p>
      ) : (
        // A phone: one column, in the order the order-N classes give. From
        // 700px the two wrappers become the two columns and the order classes
        // do nothing (their parents are blocks, not flex).
        <div className="flex flex-col gap-3 min-[700px]:grid min-[700px]:grid-cols-[minmax(0,5fr)_minmax(0,6fr)] min-[700px]:items-start">
          <div className="contents min-[700px]:block min-[700px]:min-w-0 min-[700px]:space-y-3">
            <div className="order-1">
              <Tiles d={data} rangeLabel={rangeLabel} />
            </div>
            <section
              className="order-4 bg-raised border border-line2 rounded-[20px] p-3 space-y-3"
              aria-label={`Spend against GMV by ${data.seriesUnit}`}
            >
              <div className="flex items-center justify-between gap-2">
                <p className="text-sm font-semibold text-fg truncate">
                  Spend vs GMV · {data.range === 'live' ? `by ${data.seriesUnit}` : `last ${data.series.length} days`}
                </p>
                <span className="flex gap-3 text-[11px] text-faint shrink-0">
                  <Key className="bg-muted">Spend</Key>
                  <Key className="bg-accent">GMV</Key>
                </span>
              </div>
              <div className="pt-3">
                <SpendChart series={data.series} unit={data.seriesUnit} />
              </div>
            </section>
            {shop === 'all' && (
              <div className="order-3">
                <ByShop shops={data.shops} />
              </div>
            )}
          </div>

          <div className="contents min-[700px]:block min-[700px]:min-w-0 min-[700px]:space-y-3">
            <div className="order-5">
              <Campaigns
                views={allCampaigns}
                live={data.range === 'live'}
                showShop={shop === 'all'}
                control={control}
                onOpen={(id) => setOpen({ kind: 'campaign', id })}
                onToggle={(id) => setOpen({ kind: 'toggle', id })}
              />
            </div>
            <div className="order-2">
              <Balances shops={data.shops} control={control} onTopUp={(s) => setOpen({ kind: 'topup', shop: s })} />
            </div>
            <div className="order-6">
              <ChangeLog entries={mine} testData={!!source.testData} />
            </div>
          </div>
        </div>
      )}

      {openView && open?.kind === 'campaign' && (
        <CampaignSheet
          view={openView}
          shopCampaigns={shopCampaigns(openView)}
          canControl={control}
          source={source}
          who={who}
          by={by}
          period={period}
          onClose={close}
          onChanged={() => void load()}
        />
      )}
      {openView && open?.kind === 'toggle' && control && (
        <ToggleSheet view={openView} shopCampaigns={shopCampaigns(openView)} source={source} who={who} by={by} onClose={close} onChanged={() => void load()} />
      )}
      {topUpShop && control && <TopUpSheet shop={topUpShop} onClose={close} />}
      {liveOpen && <LiveSheet initial={live ?? defaultWindow(Date.now())} onApply={applyLive} onClose={closeLive} />}
    </div>
  )
}

function Segments<T extends string>({ label, value, options, onPick }: { label: string; value: T; options: [T, string][]; onPick: (v: T) => void }) {
  return (
    <div className="[@media(max-height:500px)]:flex-1 min-w-0 flex gap-1 p-1 rounded-2xl bg-sunken border border-line2" role="group" aria-label={label}>
      {options.map(([v, text]) => (
        <button
          key={v}
          type="button"
          aria-pressed={value === v}
          onClick={() => onPick(v)}
          className={`flex-1 min-w-0 min-h-11 rounded-xl text-sm truncate ${value === v ? 'bg-raised border border-line text-fg font-semibold' : 'text-muted'}`}
        >
          {text}
        </button>
      ))}
    </div>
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

/** Studio's big-figure tile, as on the Orders screen. */
function Tile({
  label,
  shown,
  exact,
  note,
  tone = 'text-fg',
  wide,
  plain,
}: {
  label: string
  shown: string
  exact?: string
  note?: string
  tone?: string
  wide?: boolean
  /** Regular figures, not the pixel face, whose point sits low (reads as a comma) and which has no ×. */
  plain?: boolean
}) {
  return (
    <div className={`flex flex-col bg-raised border border-line2 rounded-[20px] p-3 min-[400px]:p-3.5 min-w-0 ${wide ? 'col-span-2' : ''}`} title={exact}>
      {/* Wraps rather than truncates: "ROAS (TikTok calls this ROI)" is the label Brien asked for, whole. */}
      <p className="text-xs leading-snug text-muted">{label}</p>
      <p className={`${plain ? '' : 'studio-pixel '}pt-1.5 text-[26px] min-[400px]:text-[30px] font-bold tracking-tight tabular-nums leading-none truncate ${tone}`}>
        {exact ? (
          <>
            <span aria-hidden="true">{shown}</span>
            <span className="sr-only">{exact}</span>
          </>
        ) : (
          shown
        )}
      </p>
      {note && <p className="mt-auto pt-1.5 text-[11px] text-faint">{note}</p>}
    </div>
  )
}

/**
 * Whole dollars on a tile ("S$4,894"): the pixel face's point sits low, so
 * "S$4.9k" read as "S$4,9k". From S$100k it is "S$130k", still with no point.
 * The exact figure is beside it for a screen reader.
 */
function tileMoney(v: number): string {
  return Math.abs(v) < 99_999.5 ? sgd(v) : sgdShort(v)
}

/** "S$0.78 profit per S$1 spent", or what it loses. */
function profitNote(roi: number | null): string {
  if (roi == null) return 'Profit after cost of goods, per S$1 spent'
  const each = `S$${Math.abs(roi).toFixed(2)}`
  return roi < 0 ? `Loses ${each} per S$1 spent, after cost of goods` : `${each} profit per S$1 spent, after cost of goods`
}

function Tiles({ d, rangeLabel }: { d: Dashboard; rangeLabel: string }) {
  const t = d.totals
  const roiTone = t.profitRoi == null ? 'text-fg' : t.profitRoi < 0 ? 'text-bad' : 'text-ok'
  return (
    <section className="grid grid-cols-2 gap-2" aria-label={`Totals, ${rangeLabel}`}>
      <Tile label="Ad spend" shown={tileMoney(t.spend)} exact={sgd(t.spend, 2)} />
      <Tile label="GMV from GMV Max" shown={tileMoney(t.revenue)} exact={sgd(t.revenue, 2)} />
      <Tile label="ROAS (TikTok calls this ROI)" shown={times(t.roas)} note="GMV ÷ spend" plain />
      <Tile
        label="Profit ROI"
        shown={t.profitRoi == null ? '—' : `${t.profitRoi > 0 ? '+' : ''}${pct(t.profitRoi)}`}
        tone={roiTone}
        note={profitNote(t.profitRoi)}
      />
      <Tile
        wide
        label="Sales contribution"
        shown={pct(t.contribution)}
        note={`Share of sales from GMV Max products (includes organic sales of promoted products). ${sgd(t.revenue)} of ${sgd(t.shopGmv)} shop GMV.`}
      />
    </section>
  )
}

function Balances({ shops, control, onTopUp }: { shops: ShopView[]; control: boolean; onTopUp: (s: AdsShopKey) => void }) {
  return (
    <section className="bg-raised border border-line2 rounded-[20px] divide-y divide-hair" aria-label="Ad account balance">
      {shops.map((s) => {
        const low = s.daysLeft !== null && s.daysLeft < LOW_BALANCE_DAYS
        return (
          <div key={s.shop} className="flex items-center gap-3 pl-3.5 pr-2 py-2">
            <div className="min-w-0 flex-1">
              <p className="text-sm text-fg truncate">
                <span className="font-semibold">{s.shop}</span> balance <span className="font-semibold tabular-nums">{sgd(s.balance, 2)}</span>
              </p>
              <p className={`text-xs truncate ${low ? 'text-warn' : 'text-faint'}`}>
                {s.daysLeft === null ? 'No spend in the last 7 days' : `Lasts about ${s.daysLeft} day${s.daysLeft === 1 ? '' : 's'} at current spend`}
              </p>
            </div>
            {control && (
              <button
                type="button"
                onClick={() => onTopUp(s.shop)}
                aria-label={`Top up ${s.brand}`}
                className={`min-h-11 px-3.5 rounded-xl text-sm font-semibold shrink-0 ${low ? 'bg-accent hover:bg-accent-hover text-white' : 'border border-line text-fg'}`}
              >
                Top up
              </button>
            )}
          </div>
        )
      })}
    </section>
  )
}

/** All shops: HZ, TM and PM side by side. */
function ByShop({ shops }: { shops: ShopView[] }) {
  return (
    <section className="grid grid-cols-3 gap-2" aria-label="By shop">
      {shops.map((s) => (
        <div key={s.shop} className="min-w-0 bg-raised border border-line2 rounded-[18px] p-2.5">
          <p className="text-sm font-bold text-fg">{s.shop}</p>
          {/* A row wraps rather than cuts: "Profit ROI +124%" is wider than a third of a phone. */}
          <dl className="mt-1 space-y-1 text-xs [&>div]:flex-wrap">
            <div className="flex justify-between gap-1">
              <dt className="text-faint">Spend</dt>
              <dd className="tabular-nums text-fg truncate">{sgdShort(s.range.spend)}</dd>
            </div>
            <div className="flex justify-between gap-1">
              <dt className="text-faint">GMV</dt>
              <dd className="tabular-nums text-fg truncate">{sgdShort(s.range.revenue)}</dd>
            </div>
            <div className="flex justify-between gap-1">
              <dt className="text-faint">ROAS</dt>
              <dd className="tabular-nums text-fg">{times(s.range.roas)}</dd>
            </div>
            <div className="flex justify-between gap-1">
              <dt className="text-faint">Profit ROI</dt>
              <dd className={`tabular-nums ${s.profitRoi != null && s.profitRoi < 0 ? 'text-bad' : 'text-ok'}`}>
                {s.profitRoi == null ? '—' : `${s.profitRoi > 0 ? '+' : ''}${pct(s.profitRoi)}`}
              </dd>
            </div>
          </dl>
        </div>
      ))}
    </section>
  )
}

/**
 * The grid of a campaign row and the table's header, kept as one string so
 * they line up. A card until `lg`; a table row from `lg` (iPad landscape,
 * desktop), where the right column leaves the name room for two lines.
 */
const ROW_GRID = 'grid grid-cols-[minmax(0,1fr)_auto] lg:grid-cols-[minmax(0,1fr)_72px_60px_64px_60px_52px] items-center gap-x-2'

function Campaigns({
  views,
  live,
  showShop,
  control,
  onOpen,
  onToggle,
}: {
  views: CampaignView[]
  /** Live: the rows show the window's spend and ROAS, not today's. */
  live: boolean
  showShop: boolean
  control: boolean
  onOpen: (id: string) => void
  onToggle: (id: string) => void
}) {
  return (
    <section className="space-y-2" aria-label="Campaigns">
      <div className="flex items-baseline justify-between gap-2 px-1">
        <h2 className="text-sm font-semibold text-fg">Campaigns</h2>
        <p className="text-xs text-faint">
          {views.filter((v) => v.campaign.operation_status === 'ENABLE').length} on of {views.length}
        </p>
      </div>
      <div className="lg:bg-raised lg:border lg:border-line2 lg:rounded-[18px] lg:overflow-hidden">
        <div
          className={`hidden lg:grid ${ROW_GRID} px-3.5 py-2 text-[11px] leading-tight font-semibold tracking-wide uppercase text-faint`}
          aria-hidden="true"
        >
          <span>Campaign</span>
          <span className="text-right">Budget /day</span>
          <span className="text-right">ROI target</span>
          <span className="text-right">{live ? 'Spent live' : 'Spent today'}</span>
          <span className="text-right">{live ? 'ROAS live' : 'ROAS today'}</span>
          <span className="text-center">On</span>
        </div>
        <ul className="space-y-2 lg:space-y-0">
          {views.map((v) => (
            <CampaignRow key={v.campaign.campaign_id} v={v} live={live} showShop={showShop} control={control} onOpen={onOpen} onToggle={onToggle} />
          ))}
        </ul>
      </div>
    </section>
  )
}

/**
 * One campaign: a card on a phone, a table row on an iPad. One component,
 * so the two cannot drift (CLAUDE.md, "One row, one component").
 */
function CampaignRow({
  v,
  live,
  showShop,
  control,
  onOpen,
  onToggle,
}: {
  v: CampaignView
  live: boolean
  showShop: boolean
  control: boolean
  onOpen: (id: string) => void
  onToggle: (id: string) => void
}) {
  const c = v.campaign
  const on = c.operation_status === 'ENABLE'
  const type = c.shopping_ads_type === 'LIVE' ? 'LIVE GMV Max' : 'Product GMV Max'
  return (
    <li className={`${ROW_GRID} bg-raised border border-line2 rounded-[18px] lg:rounded-none lg:bg-transparent lg:border-0 lg:border-t lg:border-hair`}>
      <button type="button" onClick={() => onOpen(c.campaign_id)} className="min-w-0 min-h-11 text-left pl-3.5 pt-3 pb-1 lg:py-2.5" aria-label={`Open ${c.campaign_name}`}>
        {/* Two lines before it gives up: the names are what tell the rows apart. */}
        <p className={`text-[15px] lg:text-sm leading-snug font-semibold line-clamp-2 break-words ${on ? 'text-fg' : 'text-muted'}`}>{c.campaign_name}</p>
        <p className="mt-0.5 text-xs text-muted truncate">
          {showShop ? `${v.shop} · ` : ''}
          {type}
        </p>
      </button>
      <span className="row-start-1 col-start-2 lg:row-auto lg:col-auto lg:order-last flex justify-center pr-2 lg:pr-0">
        <Switch on={on} disabled={!control} label={`${c.campaign_name}: ${on ? 'on' : 'off'}`} onToggle={() => onToggle(c.campaign_id)} />
      </span>
      {/* Spend and ROAS here are today's (the live window's, on Live); the sheet shows the chosen period's, and says which. */}
      <dl className="col-span-2 grid grid-cols-4 gap-2 max-w-lg px-3.5 pb-3 pt-1 lg:contents">
        <Stat label="Budget/day" value={money(c.budget)} />
        <Stat label="ROI target" value={target(c.roas_bid)} />
        <Stat label={live ? 'Spent live' : 'Spent today'} value={sgd((live ? v.range : v.today).spend)} />
        <Stat label={live ? 'ROAS live' : 'ROAS today'} value={times((live ? v.range : v.today).roas)} />
      </dl>
    </li>
  )
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0 lg:text-right">
      <dt className="text-[11px] text-faint truncate lg:sr-only">{label}</dt>
      <dd className="text-sm font-semibold tabular-nums text-fg truncate">{value}</dd>
    </div>
  )
}

/**
 * An on/off switch: a button with aria-pressed. Tapping asks first (ToggleSheet).
 * The knob stays light in both themes (`knob`), as a phone's own switches do.
 */
function Switch({ on, disabled, label, onToggle }: { on: boolean; disabled: boolean; label: string; onToggle: () => void }) {
  return (
    <button type="button" aria-pressed={on} aria-label={label} disabled={disabled} onClick={onToggle} className="min-h-11 min-w-11 inline-flex items-center justify-center disabled:opacity-50">
      <span className={`relative block h-6 w-10 rounded-full transition-colors ${on ? 'bg-accent' : 'bg-chip2 border border-line'}`}>
        <span className={`absolute top-1 left-1 block h-4 w-4 rounded-full bg-knob shadow-sm transition-transform ${on ? 'translate-x-4' : 'translate-x-0'}`} />
      </span>
    </button>
  )
}

const clock = (ms: number) => new Date(ms).toLocaleTimeString('en-SG', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Singapore' })

function describe(e: ChangeEntry): string {
  const c = e.change
  if (c.field === 'budget') return `budget ${money(c.from)} → ${money(c.to)}/day`
  if (c.field === 'roas_bid') return `ROI target ${target(c.from)} → ${target(c.to)}`
  return `${c.from === 'ENABLE' ? 'on' : 'off'} → ${c.to === 'ENABLE' ? 'on' : 'off'}`
}

/** Every change this session: who, what, old → new, and whether it was confirmed. */
function ChangeLog({ entries, testData }: { entries: ChangeEntry[]; testData: boolean }) {
  return (
    <section className="bg-raised border border-line2 rounded-[20px] p-3 space-y-2" aria-label="Changes this session">
      <h2 className="text-sm font-semibold text-fg">Changes this session</h2>
      {entries.length === 0 ? (
        <p className="text-xs text-faint">
          None yet. Every change is listed here: who, what, old → new, and whether {testData ? 'reading it back' : 'TikTok'} confirmed it.
        </p>
      ) : (
        <ul className="divide-y divide-hair">
          {entries.map((e) => (
            <li key={e.id} className="py-2 text-xs">
              <p className="text-fg">
                <span className="tabular-nums text-faint">{clock(e.at)}</span> · {e.who} · {e.shop} {describe(e)}
              </p>
              <p className="text-faint truncate">
                {e.campaign_name} ·{' '}
                {e.outcome === 'confirmed' ? <span className="text-ok">confirmed</span> : <span className="text-warn">not sure it went through</span>}
              </p>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
