import { useCallback, useEffect, useRef, useState } from 'react'
import { bucketText, tallyOf, unsoldText } from './tally'
import {
  api,
  ApiError,
  type ExportResult,
  type ListingOrders,
  type ListingTotals,
  type OrderSummary,
  type DateWindow,
} from '../lib/api'
import type { Shop } from '../types'
import Icon from '../ui/Icon'
import CopyId from '../ui/CopyId'
import BarSpacer from '../ui/BarSpacer'
import { useDismiss } from '../ui/useDismiss'
import { useAutoRefresh } from '../hooks/useAutoRefresh'
import { useSkin } from '../lib/skin'
import { money } from '../live-sales/liveSales'
import { salesBreakdown, type Breakdown } from './breakdown'
import { SalesTile, StatTile } from './StatTiles'
import FactoryExport from './FactoryExport'
import { COST_CURRENCIES, COST_SYMBOL, costCurrencyOf } from '../lib/tiktok-rules'

/**
 * Orders, grouped by listing, inside a date and time window.
 *
 * The window is the primary filter, not a decoration on top of a listing
 * total. One listing is often used across more than one stream — the
 * convention is one listing per factory, and a factory gets visited again —
 * so "what did this listing sell" is not a well-formed question without a
 * period attached. Every figure on this screen is scoped to the window.
 *
 * Time as well as date, because a livestream is an evening rather than a day,
 * and a factory being paid for Tuesday night should not be credited with
 * Tuesday afternoon's organic sales.
 */

/**
 * How far this phone's clock is from Singapore's, in words, or '' when it is
 * on Singapore time. Every time on this screen is Singapore time; in India
 * (2½ hours behind) that is easy to misread (review, 29 Nov).
 */
function offsetFromSgt(): string {
  try {
    const now = new Date()
    const at = (tz?: string) =>
      new Date(now.toLocaleString('en-US', tz ? { timeZone: tz } : {})).getTime()
    const mins = Math.round((at() - at('Asia/Singapore')) / 60000)
    if (mins === 0) return ''
    const h = Math.floor(Math.abs(mins) / 60)
    const m = Math.abs(mins) % 60
    const span = `${h ? `${h}h` : ''}${m ? `${h ? ' ' : ''}${m}m` : ''}`
    // India is the trip this line was written for (2-8 Dec); naming it saves
    // working out whose clock is whose.
    return `your phone is ${span} ${mins < 0 ? 'behind' : 'ahead'}${mins === -150 ? ' (India)' : ''}`
  } catch {
    return ''
  }
}

/** Today in Singapore, as yyyy-MM-dd. */
function todaySgt(): string {
  // en-CA gives ISO order, which is what the input element wants.
  return new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Singapore' })
}

/** Now, in Singapore, as HH:MM. */
function clockSgt(): string {
  return new Date().toLocaleTimeString('en-SG', {
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Asia/Singapore',
  })
}

/**
 * A Singapore clock in 24 hours, "22:15", for Studio's lines (design canvas).
 * Classic keeps `clockSgt` as it was.
 */
function clock24(at: number = Date.now()): string {
  return new Date(at).toLocaleTimeString('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    timeZone: 'Asia/Singapore',
  })
}

/**
 * Whether the window has not ended yet, so its figures can still move.
 *
 * Compared as "yyyy-MM-dd HH:MM" text in Singapore time, which sorts the way
 * the instants do. sv-SE is the locale whose date-time format is exactly that.
 */
function includesNow(w: DateWindow): boolean {
  const now = new Date().toLocaleString('sv-SE', { timeZone: 'Asia/Singapore' }).slice(0, 16)
  return `${w.from_date} ${w.from_time}` <= now && now <= `${w.to_date} ${w.to_time}`
}

/**
 * Between reads while the window is still open.
 *
 * The backend pulls new orders from TikTok every minute on its own timer
 * (`syncRecentOrders`, Orders.gs), so the Sheet this reads changes about that
 * often during a stream and no faster.
 */
const POLL_MS = 60_000
/** Coming back to the tab reads at once if the figures are older than this. */
const STALE_ON_RETURN_MS = 30_000
/** A date or time being typed is read this long after the last change. */
const FIELD_SETTLE_MS = 500

export default function Orders({ shop }: { shop: Shop }) {
  const today = todaySgt()
  const studio = useSkin() === 'studio'
  // Both skins (29 Nov audit): Classic is the default, and showed bare
  // Singapore times to a phone in India with nothing to say whose clock they were.
  const offsetNote = offsetFromSgt()

  // Defaults to the whole of today. A stream is normally the evening just
  // gone, and narrowing from a full day is easier than widening from an
  // arbitrary hour.
  const [win, setWin] = useState<DateWindow>({
    from_date: today,
    from_time: '00:00',
    to_date: today,
    to_time: '23:59',
  })

  /**
   * The window the figures are read for: `win`, once it has stopped changing.
   *
   * Every change to a date or time field started a read of the whole Order
   * Items tab, and a picker being scrolled or a date typed digit by digit
   * changes the field several times on the way to the value wanted. Each was
   * a read, and their answers could land in any order.
   */
  const [readWin, setReadWin] = useState<DateWindow>(win)
  useEffect(() => {
    const timer = setTimeout(() => setReadWin(win), FIELD_SETTLE_MS)
    return () => clearTimeout(timer)
  }, [win])

  const [summary, setSummary] = useState<OrderSummary | null>(null)
  const [openListing, setOpenListing] = useState<string | null>(null)
  /** `openListing` as of now, for a read that started before it changed. */
  const openNow = useRef<string | null>(null)
  const [detail, setDetail] = useState<ListingOrders | null>(null)
  const [busy, setBusy] = useState(false)
  const [syncing, setSyncing] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [exported, setExported] = useState<ExportResult | null>(null)
  /**
   * The listings to export. Empty means every listing in the window.
   *
   * Brien, 24 Sep: a five-day window held more listings than one export can
   * build inside Google's six-minute limit, and he only ever needed a few of
   * them. Ticking the ones wanted makes the file as small as the question.
   */
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [error, setError] = useState('')
  /**
   * A failed read, kept apart from a failed action.
   *
   * The timer reads every minute. Had it shared `error`, its next good answer
   * would have wiped an export's failure off the screen before anybody had
   * read it.
   */
  const [readError, setReadError] = useState('')
  /** When the figures on screen were read, in Singapore time. */
  const [readAt, setReadAt] = useState('')
  /** The same moment as an instant, so Studio can draw it in 24 hours. */
  const [readAtMs, setReadAtMs] = useState(0)

  /**
   * Which read is on screen, by the order the reads were asked for.
   *
   * Reads overlap — the one when the window changes, the one after a Sync,
   * the timer's — and whichever answered last won, whatever it described: a
   * read asked for before a sync, answering after the sync's own read, put the
   * pre-sync figures back. An answer older than the one on screen is dropped.
   */
  const asked = useRef(0)
  const shown = useRef(0)
  /** Reads still out. The timer does not start another while any is. */
  const loading = useRef(0)
  const lastGood = useRef(0)
  const detailAsked = useRef(0)
  const detailShown = useRef(0)
  /** Nothing is set after the tab has been left. */
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  const load = useCallback(
    async (w: DateWindow) => {
      const n = ++asked.current
      loading.current++
      setBusy(true)
      try {
        const s = await api.orderSummary(shop.shop_id, w)
        if (!alive.current || n < shown.current) return
        shown.current = n
        lastGood.current = Date.now()
        setSummary(s)
        setReadAt(clockSgt())
        setReadAtMs(Date.now())
        setReadError('')
      } catch (e: unknown) {
        if (alive.current && n >= shown.current) setReadError(e instanceof ApiError ? e.display : String(e))
      } finally {
        loading.current--
        if (alive.current) setBusy(loading.current > 0)
      }
    },
    [shop.shop_id],
  )

  /** One listing's variations, for the drill-down that is open. */
  const loadDetail = useCallback(async (listingId: string, w: DateWindow) => {
    const n = ++detailAsked.current
    try {
      const d = await api.listingOrders(listingId, w)
      if (!alive.current || n < detailShown.current || openNow.current !== listingId) return
      detailShown.current = n
      setDetail(d)
    } catch (e: unknown) {
      if (alive.current && n >= detailShown.current && openNow.current === listingId) {
        setError(e instanceof ApiError ? e.display : String(e))
      }
    }
  }, [])

  useEffect(() => {
    openNow.current = null
    setOpenListing(null)
    setDetail(null)
    setError('')
    void load(readWin)
  }, [load, readWin])

  /**
   * Read again by itself while the window is still open and the tab is on
   * screen, and on coming back to it.
   *
   * It read once when opened, when the window changed and after Sync, so
   * figures left on screen during a stream stopped moving while the backend's
   * own timer kept pulling orders in. The open drill-down is read with it, or
   * its rows would disagree with the total above them.
   */
  useAutoRefresh({
    enabled: includesNow(readWin),
    everyMs: POLL_MS,
    staleAfterMs: STALE_ON_RETURN_MS,
    lastGoodAt: () => lastGood.current,
    busy: () => loading.current > 0 || syncing,
    read: async () => {
      await load(readWin)
      if (openNow.current) await loadDetail(openNow.current, readWin)
    },
  })

  // A tick for a listing no longer in this window would export something
  // nobody can see on the screen. Keep only the ones still shown.
  useEffect(() => {
    if (!summary) return
    const shown = new Set(summary.listings.map((l) => l.listing_id).filter(Boolean))
    setSelected((was) => {
      const kept = new Set([...was].filter((id) => shown.has(id)))
      return kept.size === was.size ? was : kept
    })
  }, [summary])

  const selectable = (summary?.listings ?? []).filter((l) => l.listing_id)
  const allTicked = selectable.length > 0 && selectable.every((l) => selected.has(l.listing_id))

  function toggle(id: string) {
    setSelected((was) => {
      const next = new Set(was)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  function toggleAll() {
    setSelected(allTicked ? new Set() : new Set(selectable.map((l) => l.listing_id)))
  }

  const exportLabel = exporting
    ? 'Building…'
    : selected.size
      ? `Export ${selected.size} selected`
      : `Export all ${selectable.length} listing${selectable.length === 1 ? '' : 's'}`

  /**
   * Fetch this window from TikTok, then re-read.
   *
   * Separate from loading on purpose. Reading is free and instant; syncing
   * costs TikTok calls and can take a while on a busy stream, so it is a
   * deliberate press rather than something that happens whenever a date
   * changes.
   */
  async function sync() {
    setSyncing(true)
    setError('')
    try {
      await api.syncOrders({ shop_id: shop.shop_id, ...win })
      await load(win)
      // The drill-down too: it is the same window, just synced.
      if (openNow.current) await loadDetail(openNow.current, win)
    } catch (e: unknown) {
      setError(e instanceof ApiError ? e.display : String(e))
    } finally {
      setSyncing(false)
    }
  }

  async function exportPo() {
    setExporting(true)
    setError('')
    setExported(null)
    try {
      setExported(
        await api.exportOrders({
          shop_id: shop.shop_id,
          ...win,
          ...(selected.size ? { listing_ids: [...selected] } : {}),
        }),
      )
    } catch (e: unknown) {
      setError(e instanceof ApiError ? e.display : String(e))
    } finally {
      setExporting(false)
    }
  }

  async function openDetail(listingId: string) {
    if (openListing === listingId) {
      openNow.current = null
      setOpenListing(null)
      setDetail(null)
      return
    }
    openNow.current = listingId
    setOpenListing(listingId)
    setDetail(null)
    // The other three handlers clear this before starting and this one did
    // not, so a refusal from a previous action stayed on screen while a
    // perfectly successful drill-down rendered underneath it.
    setError('')
    await loadDetail(listingId, readWin)
  }

  const [rangeOpen, setRangeOpen] = useState(false)
  /**
   * The preset last tapped, for Studio's title ("Tonight"). Kept by name
   * because the six-hour window is worked out from the clock, so by the next
   * minute it no longer equals any preset. A field typed by hand clears it.
   */
  const [chosen, setChosen] = useState<string | null>(null)

  function set(patch: Partial<DateWindow>) {
    setWin((w) => ({ ...w, ...patch }))
    setChosen(null)
  }

  /**
   * A window that runs to the end of today and is still open when Singapore
   * midnight passes carries on to the end of the new day (29 Nov audit).
   *
   * An India evening stream (20:00–23:30 IST) crosses SGT midnight at 21:30
   * IST. "Today", opened at the start of it, ended there: the window no longer
   * included now, so the screen stopped reading and its figures froze with
   * nothing to say so. Only a window untouched since it was read rolls, and
   * the preset name is dropped because the window is no longer that preset.
   */
  useEffect(() => {
    if (readWin.to_time !== '23:59' || readWin.to_date !== todaySgt() || !includesNow(readWin)) return
    const timer = setInterval(() => {
      const now = todaySgt()
      if (now <= readWin.to_date) return
      clearInterval(timer)
      setWin((w) =>
        w.from_date === readWin.from_date &&
        w.from_time === readWin.from_time &&
        w.to_date === readWin.to_date &&
        w.to_time === readWin.to_time
          ? { ...w, to_date: now }
          : w,
      )
      setChosen(null)
    }, POLL_MS)
    return () => clearInterval(timer)
  }, [readWin])

  /** Studio: the saved-file card is under the list, so bring it into view once it lands. */
  const savedCard = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    if (studio && exported) savedCard.current?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' })
  }, [studio, exported])

  /** A day, in Singapore, `back` days ago. */
  function sgtDay(back = 0) {
    return new Date(Date.now() - back * 86400000).toLocaleDateString('en-CA', {
      timeZone: 'Asia/Singapore',
    })
  }

  /**
   * The four windows a real question actually takes.
   *
   * Last night is the common one — a stream runs into the evening and the
   * purchase order is cut the next morning. Typing four fields to say that was
   * the single biggest waste of space on this screen.
   */
  // A rolling window for a stream that is still going, in Singapore time like
  // everything here. It was Studio's only; Classic has it too since the 29 Nov
  // audit, because an India evening stream crosses Singapore midnight and no
  // day-based preset holds all of it.
  const sixHoursAgo = new Date(Date.now() - 6 * 3600000)
    .toLocaleString('sv-SE', { timeZone: 'Asia/Singapore' })
    .slice(0, 16)
  const presets = [
    {
      label: 'Last 6 hours (to now)',
      win: {
        from_date: sixHoursAgo.slice(0, 10),
        from_time: sixHoursAgo.slice(11, 16),
        to_date: today,
        to_time: '23:59',
      },
    },
    // To 06:00 this morning, not midnight (29 Nov audit): a stream from India
    // (20:00–23:30 IST is 22:30–02:00 SGT) ran past Singapore midnight, and
    // the purchase order cut from "last night" lost its tail.
    {
      label: 'Last night 6pm–6am',
      win: { from_date: sgtDay(1), from_time: '18:00', to_date: today, to_time: '06:00' },
    },
    {
      label: 'Today',
      win: { from_date: today, from_time: '00:00', to_date: today, to_time: '23:59' },
    },
    {
      label: 'Yesterday',
      win: { from_date: sgtDay(1), from_time: '00:00', to_date: sgtDay(1), to_time: '23:59' },
    },
    {
      label: 'Last 7 days',
      win: { from_date: sgtDay(6), from_time: '00:00', to_date: today, to_time: '23:59' },
    },
  ]

  /** The window as one line, for the chip. */
  const rangeLabel = `${shortDate(win.from_date)} ${win.from_time} → ${shortDate(win.to_date)} ${win.to_time} SGT`

  if (studio) {
    /*
      Studio: the design canvas (Orders.dc.html, 29 Nov). The same state,
      handlers and sheet as Classic below; only the drawing differs. Big
      numbers first, because mid-stream this screen is read from arm's length;
      the listing cards say what each one cost us, which is the purchase-order
      question.
    */
    const picked =
      (chosen ? presets.find((p) => p.label === chosen) : undefined) ??
      presets.find(
        (p) =>
          p.win.from_date === win.from_date &&
          p.win.from_time === win.from_time &&
          p.win.to_date === win.to_date &&
          p.win.to_time === win.to_time,
      )
    const title = picked
      ? (STUDIO_TITLES[picked.label] ?? picked.label)
      : win.from_date === win.to_date
        ? shortDate(win.from_date)
        : `${shortDate(win.from_date)} – ${shortDate(win.to_date)}`
    const chip = picked ? (STUDIO_CHIPS[picked.label] ?? picked.label) : rangeLabel
    // A window that runs to the end of today has really only run to now.
    const end = win.to_date === today && win.to_time === '23:59' && includesNow(win) ? clock24() : win.to_time
    const times =
      win.from_date === win.to_date
        ? `${win.from_time}–${end}`
        : `${shortDate(win.from_date)} ${win.from_time} – ${shortDate(win.to_date)} ${end}`
    const breakdown = salesBreakdown(summary)
    const countChars = summary
      ? Math.max(countText(summary.total_orders).length, countText(summary.total_units).length)
      : 0

    return (
      <div className="space-y-3">
        <div className="px-1 pt-1">
          <p className="font-mono text-xs tracking-[0.12em] text-muted uppercase truncate">
            Orders · {shop.brand}
          </p>
          <h1 className="mt-1.5 text-[34px] leading-[1.05] font-bold tracking-tight text-fg truncate">{title}</h1>
        </div>

        <div className="space-y-2">
          <div className="flex items-center gap-2">
            <button
              onClick={() => setRangeOpen(true)}
              className="flex-1 min-w-0 min-h-12 px-3.5 inline-flex items-center gap-2 rounded-2xl bg-raised border border-line text-left"
            >
              <Icon name="calendar" size={16} className="text-muted" />
              <span className="text-sm text-fg truncate flex-1">{chip}</span>
              <Icon name="chevron-down" size={14} className="text-faint" />
            </button>
            <button
              onClick={() => void sync()}
              disabled={syncing}
              className="min-h-12 px-4 inline-flex items-center gap-2 rounded-2xl bg-accent hover:bg-accent-hover disabled:opacity-50 text-sm font-bold text-white shrink-0"
            >
              <Icon name="sync" size={16} className={syncing ? 'animate-spin' : ''} />
              {syncing ? 'Syncing…' : 'Sync'}
            </button>
          </div>
          <p className="text-xs text-muted px-1">
            {times} SGT{offsetNote ? ` · ${offsetNote}` : ''}
          </p>
        </div>

        {summary && (
          <>
            <div className="grid grid-cols-3 gap-2">
              {/* Grouped as the breakdown groups them, and sized together so the
                  two counts stay one size when one of them has to shrink. */}
              <StatTile label="Orders" value={countText(summary.total_orders)} chars={countChars} />
              <StatTile label="Units" value={countText(summary.total_units)} chars={countChars} />
              {/* Net: kept sales, after cancellations and refunds (total_revenue = sold_value). */}
              <SalesTile label="Net sales" amount={summary.total_revenue} />
            </div>
            {breakdown && <SalesBreakdownCard breakdown={breakdown} />}
            <p className="text-xs text-muted px-1">
              {error || readError ? (
                // As in Classic: the figures above are from an earlier read.
                <span className="text-warn">From the last good read{readAtMs ? ` at ${clock24(readAtMs)} SGT` : ''}</span>
              ) : (
                readAtMs > 0 && (
                  <>
                    Synced from TikTok {clock24(readAtMs)} SGT ·{' '}
                    {busy || syncing ? <span>checking…</span> : <span className="text-ok">up to date</span>}
                  </>
                )
              )}
            </p>
          </>
        )}

        {(error || readError) && (
          <p className="text-sm text-bad bg-bad-tint border border-bad-line rounded-lg px-4 py-2">
            {error || readError}
          </p>
        )}

        {busy && !summary ? (
          <p className="text-sm text-faint py-10 text-center">Loading…</p>
        ) : !summary || summary.listings.length === 0 ? (
          <div className="bg-raised border border-line2 border-dashed rounded-xl px-4 py-8 text-center">
            <p className="text-sm text-faint">No orders in this window</p>
            <p className="text-xs text-ghost mt-1">
              If you expected some, press <span className="text-muted">Sync</span> — nothing appears here
              until it has been fetched.
            </p>
          </div>
        ) : (
          <>
            {/* iPad: no fixed bottom bar, so export sits in the flow, as in Classic. */}
            <div className="hidden md:flex items-center gap-2 bg-raised border border-line2 rounded-xl p-3">
              <button
                onClick={() => void exportPo()}
                disabled={exporting}
                className="min-h-11 px-4 rounded-lg bg-ok-solid disabled:opacity-50 text-on-ok text-sm font-semibold flex items-center gap-2"
              >
                <Icon name="download" size={18} />
                {exportLabel}
              </button>
              <p className="text-xs text-faint flex-1">
                Tick the listings you need for a smaller, faster file. Nothing ticked exports every listing in
                this window.
              </p>
            </div>

            {/* One file per factory (9 Dec), beside the ticked-listing export. */}
            <FactoryExport shop={shop} summary={summary} win={win} studio />

            <div className="flex items-center gap-2 px-0.5">
              <button
                onClick={toggleAll}
                className="min-h-11 px-3 -ml-1 inline-flex items-center gap-2 rounded-lg text-[13px] text-fg2"
              >
                <Tick on={allTicked} />
                {allTicked ? 'Clear all' : 'Select all'}
              </button>
              <span className="text-xs text-faint">
                {selected.size ? `${selected.size} of ${selectable.length} selected` : 'None selected: export takes all'}
              </span>
            </div>

            <ul className="space-y-2">
              {summary.listings.map((l) => {
                const name = l.product_name || l.listing_id
                const extra = [
                  `${l.order_count} order${l.order_count === 1 ? '' : 's'}`,
                  grossHint(l),
                  l.unsold_units > 0 ? unsoldText(l.unsold_units, l) : '',
                  bucketText(tallyOf(l)) || '',
                  l.latest_order_sgt ? `last ${l.latest_order_sgt}` : '',
                ].filter(Boolean)
                return (
                  <li key={l.listing_id || l.product_name} className="bg-raised border border-line2 rounded-[18px]">
                    <div className="flex items-center">
                      {/* A tap anywhere on the card still opens it: it bubbles
                          to this div, the name is the real button (keyboard,
                          screen readers), and only Copy stops the tap (Brien,
                          9 Dec: a copy button next to the listing ID). The
                          name alone is the button so Copy's 44px target, which
                          reaches above its line, overlaps no other control. */}
                      <div
                        onClick={() => void openDetail(l.listing_id)}
                        className="flex-1 min-w-0 text-left pl-3.5 pr-1 py-3 cursor-pointer"
                      >
                        <button
                          type="button"
                          aria-expanded={openListing === l.listing_id}
                          className="flex items-center w-full min-h-11 -my-2.5 text-left"
                        >
                          {/* 44px to tap, without adding to the row. */}
                          <span className="min-w-0 truncate text-[15px] font-semibold text-fg">{name}</span>
                        </button>
                        <p className="mt-1 text-xs text-muted">
                          {l.units} {l.units === 1 ? 'unit' : 'units'} · <span className="tabular-nums">{money(l.revenue)}</span>
                          <CostNote l={l} />
                        </p>
                        <p className="mt-0.5 text-xs text-faint">
                          {/* Each piece stays whole ("last 2026-12-09 20:47"
                              never splits): the line breaks only at a " · ". */}
                          {extra.map((x, i) => (
                            <span key={i}>
                              {i > 0 ? ' · ' : ''}
                              <span className="whitespace-nowrap">{x}</span>
                            </span>
                          ))}
                          {l.listing_id && (
                            // The ID and its Copy wrap as one, so Copy is never
                            // stranded at the start of a line on its own.
                            <>
                            {' · '}
                            <span className="whitespace-nowrap">
                              <span className="font-mono text-faint">{l.listing_id}</span>
                              <CopyId id={l.listing_id} label="listing ID" inline />
                            </span>
                            </>
                          )}
                        </p>
                      </div>
                      {l.listing_id ? (
                        <button
                          onClick={() => toggle(l.listing_id)}
                          role="checkbox"
                          aria-checked={selected.has(l.listing_id)}
                          aria-label={`Export ${name}`}
                          className="min-h-11 min-w-11 mr-1.5 inline-flex items-center justify-center shrink-0"
                        >
                          <Tick on={selected.has(l.listing_id)} />
                        </button>
                      ) : (
                        // No listing id: no sheet of its own to export, so nothing to tick.
                        <span className="min-w-11 mr-1.5 shrink-0" />
                      )}
                    </div>
                    {openListing === l.listing_id && (
                      <div className="border-t border-line2 px-3.5 py-3">
                        {!detail ? (
                          <p className="text-xs text-faint">Loading variations…</p>
                        ) : (
                          <VariationTable detail={detail} />
                        )}
                      </div>
                    )}
                  </li>
                )
              })}
            </ul>

            {exported && (
              <div
                ref={savedCard}
                className="rounded-[22px] p-4 bg-raised border border-accent/30 space-y-1.5"
              >
                <p className="text-[15px] font-semibold text-accent flex items-center gap-1.5">
                  <Icon name="check" size={16} />
                  Purchase order saved to the shared drive
                </p>
                <p className="text-[13px] text-fg2">
                  {exported.listings} listing{exported.listings === 1 ? '' : 's'} · {exported.units} units ·{' '}
                  {money(exported.revenue)}
                  {typeof exported.photos_placed === 'number'
                    ? ` · ${exported.photos_placed} photo${exported.photos_placed === 1 ? '' : 's'}`
                    : ''}
                </p>
                <p className="text-xs text-muted break-words">
                  {exported.name}
                  {exported.folder ? ` · in ${exported.folder}` : ''}
                </p>
                {exported.photos_missing ? (
                  <p className="text-[13px] text-warn">
                    {exported.photos_missing} photo{exported.photos_missing === 1 ? '' : 's'} shown as a link
                    instead (reason in the Log tab and on the cell)
                  </p>
                ) : null}
                {exported.photos_skipped ? (
                  <p className="text-[13px] text-warn">
                    {exported.photos_skipped} photo{exported.photos_skipped === 1 ? ' was' : 's were'} skipped so the
                    file could be saved inside Google&rsquo;s six-minute limit. Every figure is complete. For every
                    photo, export fewer days or one listing at a time.
                  </p>
                ) : null}
                <div className="flex flex-wrap gap-2 pt-1.5">
                  <a
                    href={exported.url}
                    target="_blank"
                    rel="noreferrer"
                    className="min-h-11 inline-flex items-center px-4 rounded-lg bg-accent text-white text-sm font-semibold"
                  >
                    Open the Excel file
                  </a>
                  {exported.folder_url && (
                    <a
                      href={exported.folder_url}
                      target="_blank"
                      rel="noreferrer"
                      className="min-h-11 inline-flex items-center px-4 rounded-lg border border-line text-fg2 text-sm"
                    >
                      Open the folder
                    </a>
                  )}
                </div>
              </div>
            )}
          </>
        )}

        {rangeOpen && (
          <RangeSheet
            win={win}
            presets={presets}
            onSet={set}
            onPreset={setChosen}
            onApply={() => {
              setRangeOpen(false)
              void sync()
            }}
            onClose={() => setRangeOpen(false)}
            syncing={syncing}
          />
        )}

        {/* Export, fixed above the tab bar on a phone: the same bar as Classic. */}
        {summary && summary.listings.length > 0 && (
          <div
            className="md:hidden fixed left-0 right-0 z-10 px-3 py-1.5 bg-surface border-t border-line2"
            style={{ bottom: 'calc(3.5rem + env(safe-area-inset-bottom))' }}
          >
            <div className="max-w-5xl mx-auto flex items-center gap-2">
              <button
                onClick={() => void exportPo()}
                disabled={exporting}
                className="flex-1 min-h-11 rounded-xl bg-ok-solid disabled:opacity-50 text-on-ok text-[15px] font-semibold flex items-center justify-center gap-2"
              >
                <Icon name="download" size={18} />
                {exportLabel}
              </button>
            </div>
          </div>
        )}
        {summary && summary.listings.length > 0 && <BarSpacer />}
      </div>
    )
  }

  const classicBreakdown = salesBreakdown(summary)
  return (
    <div className="space-y-2.5">
      {/*
        The whole filter, in 44 px.

        It was four date and time inputs, two preset buttons, a sync button and
        two paragraphs of explanation — about 330 px before a single figure.
        The window is one chip that opens a sheet, and Sync sits beside it
        because the two are always used together.
      */}
      <div className="flex items-center gap-2 h-11">
        <button
          onClick={() => setRangeOpen(true)}
          className="flex-1 min-w-0 h-9 px-3 inline-flex items-center gap-2 rounded-lg bg-raised border border-line text-left"
        >
          <Icon name="calendar" size={16} className="text-muted" />
          <span className="text-[13px] text-fg truncate flex-1">{rangeLabel}</span>
          <Icon name="chevron-down" size={14} className="text-faint" />
        </button>
        <button
          onClick={() => void sync()}
          disabled={syncing}
          className="h-9 px-3 inline-flex items-center gap-1.5 rounded-lg bg-accent hover:bg-accent-hover disabled:opacity-50 text-[13px] font-semibold text-white shrink-0"
        >
          <Icon name="sync" size={16} className={syncing ? 'animate-spin' : ''} />
          {syncing ? 'Syncing…' : 'Sync'}
        </button>
      </div>

      {/* One line instead of a card: three numbers and when they are from. */}
      {summary && (
        <div className="flex items-baseline gap-3 flex-wrap text-[13px] px-0.5">
          <span className="text-fg2">
            <span className="font-semibold text-fg">{countText(summary.total_orders)}</span> orders
          </span>
          <span className="text-fg2">
            <span className="font-semibold text-fg">{countText(summary.total_units)}</span> items
          </span>
          {/* Net: kept sales, after cancellations and refunds (total_revenue =
              sold_value), as Studio's tile. Grouped and whole, never cut: on
              a 320 px phone the line wraps before the amount does. */}
          <span className="text-fg2 whitespace-nowrap">
            <span data-net-total className="font-semibold text-fg font-mono">
              {money(summary.total_revenue)}
            </span>{' '}
            net sales
          </span>
          <span className="flex-1" />
          {/* When the last read failed, the numbers beside it are from an
              earlier one. Saying so is the difference between figures and
              figures somebody trusts: an error banner over live-looking totals
              invites reading them as current. */}
          {error || readError ? (
            <span className="text-xs text-warn">from the last good read</span>
          ) : (
            // Every read, not only one after Sync: the screen now reads by
            // itself, and a figure needs its time beside it to be trusted.
            readAt && <span className="text-xs text-faint">read {readAt} SGT</span>
          )}
        </div>
      )}
      {offsetNote && (
        <p className="text-xs text-muted px-0.5 -mt-1">Times are Singapore time ({offsetNote})</p>
      )}
      {/* Gross to net, as Studio has it under its tiles (6 Dec; Classic 7 Dec). */}
      {classicBreakdown && <SalesBreakdownCard breakdown={classicBreakdown} classic />}

      {(error || readError) && (
        <p className="text-sm text-bad bg-bad-tint border border-bad-line rounded-lg px-4 py-2">
          {error || readError}
        </p>
      )}

      {busy && !summary ? (
        <p className="text-sm text-faint py-10 text-center">Loading…</p>
      ) : !summary || summary.listings.length === 0 ? (
        <div className="bg-raised border border-line2 border-dashed rounded-xl px-4 py-8 text-center">
          <p className="text-sm text-faint">No orders in this window</p>
          <p className="text-xs text-ghost mt-1">
            If you expected some, press <span className="text-muted">Sync from TikTok</span> —
            nothing appears here until it has been fetched.
          </p>
        </div>
      ) : (
        <>
          <div className="space-y-2.5">
            {/* On an iPad there is no fixed bottom bar, so the export controls
                live in the flow here instead. Same handler, same state. */}
            <div className="hidden md:flex items-center gap-2 bg-raised border border-line2 rounded-xl p-3">
              <button
                onClick={() => void exportPo()}
                disabled={exporting}
                className="min-h-11 px-4 rounded-lg bg-ok-solid disabled:opacity-50 text-on-ok text-sm font-semibold flex items-center gap-2"
              >
                <Icon name="download" size={18} />
                {exportLabel}
              </button>
              <p className="text-xs text-faint flex-1">
                Tick the listings you need for a smaller, faster file. Nothing ticked exports every listing
                in this window.
              </p>
            </div>

            {exported && (
              <div className="text-xs text-ok bg-ok-tint border border-ok-line rounded-lg px-3 py-3 space-y-2">
                <p className="font-medium text-ok flex items-center gap-1.5">
                  <Icon name="check" size={16} />
                  Purchase order saved to the shared drive
                </p>
                <p className="break-words">{exported.name}</p>
                <p className="text-ok/70">
                  {exported.listings} listing{exported.listings === 1 ? '' : 's'} ·{' '}
                  {exported.units} units · {money(exported.revenue)}
                  {exported.folder ? ` · in ${exported.folder}` : ''}
                </p>
                {/* Said here so nobody has to open the file to learn a photo
                    did not make it. The reason for each is in the Log tab
                    and as a note on the cell itself. */}
                {typeof exported.photos_placed === 'number' && (
                  <p className={exported.photos_missing ? 'text-warn' : 'text-ok/70'}>
                    {exported.photos_placed} photo{exported.photos_placed === 1 ? '' : 's'} placed
                    {exported.photos_missing
                      ? ` · ${exported.photos_missing} shown as a link instead (reason in the Log tab and on the cell)`
                      : ''}
                  </p>
                )}
                {exported.photos_skipped ? (
                  <p className="text-warn">
                    {exported.photos_skipped} photo{exported.photos_skipped === 1 ? ' was' : 's were'} skipped so the
                    file could be saved inside Google&rsquo;s six-minute limit. Every figure is complete. For every
                    photo, export fewer days or one listing at a time.
                  </p>
                ) : null}
                <div className="flex flex-wrap gap-2 pt-1">
                  <a
                    href={exported.url}
                    target="_blank"
                    rel="noreferrer"
                    className="min-h-11 inline-flex items-center px-4 rounded-lg bg-ok-solid text-on-ok font-medium"
                  >
                    Open the Excel file
                  </a>
                  {exported.folder_url && (
                    <a
                      href={exported.folder_url}
                      target="_blank"
                      rel="noreferrer"
                      className="min-h-11 inline-flex items-center px-4 rounded-lg border border-ok-line text-ok"
                    >
                      Open the folder
                    </a>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* One file per factory (9 Dec), beside the ticked-listing export. */}
          <FactoryExport shop={shop} summary={summary} win={win} studio={false} />

          <div className="flex items-center gap-2 px-0.5">
            <button
              onClick={toggleAll}
              className="min-h-11 px-3 -ml-1 inline-flex items-center gap-2 rounded-lg text-[13px] text-fg2"
            >
              <Tick on={allTicked} />
              {allTicked ? 'Clear all' : 'Select all'}
            </button>
            <span className="text-xs text-faint">
              {selected.size ? `${selected.size} of ${selectable.length} selected` : 'None selected: export takes all'}
            </span>
          </div>

          <ul className="space-y-2">
            {summary.listings.map((l) => (
              <li key={l.listing_id || l.product_name} className="bg-raised border border-line2 rounded-xl flex items-start">
                {l.listing_id ? (
                  <button
                    onClick={() => toggle(l.listing_id)}
                    role="checkbox"
                    aria-checked={selected.has(l.listing_id)}
                    aria-label={`Export ${l.product_name || l.listing_id}`}
                    className="min-h-11 min-w-11 mt-1.5 ml-1.5 inline-flex items-center justify-center shrink-0"
                  >
                    <Tick on={selected.has(l.listing_id)} />
                  </button>
                ) : (
                  // No listing id: no sheet of its own to export, so nothing to tick.
                  <span className="min-w-11 ml-1.5 shrink-0" />
                )}
                <div className="flex-1 min-w-0">
                {/* As Studio: a tap anywhere on the card opens it, the name
                    line is the real button, and Copy beside the listing ID
                    stops its own tap (Brien, 9 Dec). */}
                {/* The name button keeps its 44px target without adding to
                    the row (negative margins), and the gaps between the lines
                    are a few px wider than they were so that target and
                    Copy's do not overlap. */}
                <div
                  onClick={() => void openDetail(l.listing_id)}
                  className="w-full text-left pl-1 pr-4 pt-3 pb-3.5 cursor-pointer"
                >
                  <button
                    type="button"
                    aria-expanded={openListing === l.listing_id}
                    className="flex items-center gap-2 w-full min-h-11 -my-3 text-left"
                  >
                    <span className="block text-sm text-fg font-medium truncate flex-1">
                      {l.product_name || l.listing_id}
                    </span>
                    <span className="block text-sm text-fg shrink-0">{money(l.revenue)}</span>
                  </button>
                  <p className="text-xs text-faint mt-1">
                    {/* "sold" not "units", to match the table below it. The
                        card said "60 units" and the table said "Units", and
                        neither said that cancelled ones were excluded from
                        both — which is the whole question somebody has when
                        the figure is lower than what was called out on air. */}
                    {l.units} sold · {l.order_count} order
                    {l.order_count === 1 ? '' : 's'}
                    {/* What was ordered, when some of it did not stay sold (as Studio). */}
                    {grossHint(l) && <span> · {grossHint(l)}</span>}
                    {/* Shown rather than hidden: a factory asking why the number
                        is lower than what was called out on air deserves this. */}
                    {l.unsold_units > 0 && (
                      <span className="text-warn/80">
                        {' '}
                        · {unsoldText(l.unsold_units, l)}
                      </span>
                    )}
                    {/* Refunded, returning, on hold, unrecognised. A unit in
                        one of these left the sold figure without entering the
                        cancelled one, so without this line it is simply not on
                        the page — which is how a count stops reconciling. */}
                    {bucketText(tallyOf(l)) && (
                      <span className="text-warn/80"> · {bucketText(tallyOf(l))}</span>
                    )}
                    {l.latest_order_sgt && (
                      <span className="text-ghost"> · last {l.latest_order_sgt}</span>
                    )}
                  </p>
                  {l.listing_id && (
                    <div className="flex items-center min-w-0 mt-1">
                      <p className="text-xs font-mono text-ref/70 truncate">{l.listing_id}</p>
                      <CopyId id={l.listing_id} label="listing ID" inline />
                    </div>
                  )}
                </div>

                {openListing === l.listing_id && (
                  <div className="border-t border-line2 pl-1 pr-4 py-3">
                    {!detail ? (
                      <p className="text-xs text-faint">Loading variations…</p>
                    ) : (
                      <VariationTable detail={detail} grouped />
                    )}
                  </div>
                )}
                </div>
              </li>
            ))}
          </ul>
        </>
      )}

      {rangeOpen && (
        <RangeSheet
          win={win}
          presets={presets}
          onSet={set}
          onApply={() => {
            setRangeOpen(false)
            void sync()
          }}
          onClose={() => setRangeOpen(false)}
          syncing={syncing}
        />
      )}

      {/*
        Export, fixed above the tab bar.

        It used to sit inside the summary card, which on a phone means
        scrolling past every listing to reach it — and it is the last thing
        anyone does on this screen. Its label says what it will export: the
        ticked listings, or all of them.
      */}
      {summary && summary.listings.length > 0 && (
        <div
          className="md:hidden fixed left-0 right-0 z-10 px-3 py-1.5 bg-surface border-t border-line2"
          style={{ bottom: 'calc(3.5rem + env(safe-area-inset-bottom))' }}
        >
          <div className="max-w-5xl mx-auto flex items-center gap-2">
            <button
              onClick={() => void exportPo()}
              disabled={exporting}
              className="flex-1 min-h-11 rounded-xl bg-ok-solid disabled:opacity-50 text-on-ok text-[15px] font-semibold flex items-center justify-center gap-2"
            >
              <Icon name="download" size={18} />
              {exportLabel}
            </button>
          </div>
        </div>
      )}

      {/* Clears the fixed export bar this screen adds. */}
      {summary && summary.listings.length > 0 && <BarSpacer />}
    </div>
  )
}

/**
 * The date window, on demand.
 *
 * Presets first and biggest, because they answer the question almost every
 * time; the four fields are underneath for the rest. "Apply and sync" is one
 * button because choosing a window and then forgetting to sync it is how you
 * end up exporting yesterday's figures.
 */
function RangeSheet({
  win,
  presets,
  onSet,
  onPreset,
  onApply,
  onClose,
  syncing,
}: {
  win: DateWindow
  presets: { label: string; win: DateWindow }[]
  onSet: (patch: Partial<DateWindow>) => void
  /** Which preset was tapped, after `onSet` has applied its window. */
  onPreset?: (label: string) => void
  onApply: () => void
  onClose: () => void
  syncing: boolean
}) {
  useDismiss(onClose)
  return (
    <div className="fixed inset-0 z-40 flex items-end sm:items-center justify-center">
      <button className="absolute inset-0 bg-scrim" onClick={onClose} aria-label="Close" />
      <div className="relative w-full sm:max-w-md max-h-[85dvh] overflow-y-auto bg-surface border-t sm:border border-line rounded-t-2xl sm:rounded-2xl p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] space-y-3">
        <div className="flex items-center gap-2">
          {/* Says whose clock (29 Nov audit): the backend reads these fields as
              Singapore time, and in India 19:00 typed meaning IST is 16:30 IST. */}
          <h2 className="text-sm font-semibold text-fg flex-1">
            Date and time <span className="font-normal text-muted">· Singapore time (SGT)</span>
          </h2>
          <button
            onClick={onClose}
            className="min-h-11 min-w-11 -mr-1 inline-flex items-center justify-center text-muted"
            aria-label="Close"
          >
            <Icon name="close" size={20} />
          </button>
        </div>

        <div className="flex flex-wrap gap-2">
          {presets.map((preset) => {
            const on =
              preset.win.from_date === win.from_date &&
              preset.win.from_time === win.from_time &&
              preset.win.to_date === win.to_date &&
              preset.win.to_time === win.to_time
            return (
              <button
                key={preset.label}
                onClick={() => {
                  onSet(preset.win)
                  onPreset?.(preset.label)
                }}
                aria-pressed={on}
                className={`min-h-10 px-3 rounded-lg text-[13px] border ${
                  on ? 'bg-accent border-accent text-white' : 'bg-sunken border-line text-fg2'
                }`}
              >
                {preset.label}
              </button>
            )
          })}
        </div>

        <div className="grid grid-cols-2 gap-2">
          <Field label="From">
            <input
              type="date"
              value={win.from_date}
              max={win.to_date}
              onChange={(e) => onSet({ from_date: e.target.value })}
              className="w-full bg-sunken border border-line rounded-lg px-2.5 min-h-11 text-sm text-fg outline-none focus:border-accent"
            />
            <input
              type="time"
              value={win.from_time}
              onChange={(e) => onSet({ from_time: e.target.value })}
              className="w-full bg-sunken border border-line rounded-lg px-2.5 min-h-11 text-sm text-fg outline-none focus:border-accent"
            />
          </Field>
          <Field label="To">
            <input
              type="date"
              value={win.to_date}
              min={win.from_date}
              onChange={(e) => onSet({ to_date: e.target.value })}
              className="w-full bg-sunken border border-line rounded-lg px-2.5 min-h-11 text-sm text-fg outline-none focus:border-accent"
            />
            <input
              type="time"
              value={win.to_time}
              onChange={(e) => onSet({ to_time: e.target.value })}
              className="w-full bg-sunken border border-line rounded-lg px-2.5 min-h-11 text-sm text-fg outline-none focus:border-accent"
            />
          </Field>
        </div>

        <button
          onClick={onApply}
          disabled={syncing}
          className="w-full min-h-12 rounded-xl bg-accent hover:bg-accent-hover disabled:opacity-50 text-[15px] font-semibold text-white flex items-center justify-center gap-2"
        >
          <Icon name="sync" size={18} className={syncing ? 'animate-spin' : ''} />
          {syncing ? 'Syncing…' : 'Apply and sync from TikTok'}
        </button>
        <p className="text-xs text-faint text-center">
          Re-syncing the same window updates cancellations, never duplicates.
        </p>
      </div>
    </div>
  )
}

/** A checkbox mark, drawn to match the app rather than the platform's own. */
function Tick({ on }: { on: boolean }) {
  return (
    <span
      className={`w-5 h-5 rounded-md border inline-flex items-center justify-center ${
        on ? 'bg-accent border-accent text-white' : 'bg-sunken border-line'
      }`}
    >
      {on && <Icon name="check" size={14} />}
    </span>
  )
}

/**
 * Studio's gross-to-net card under the tiles (6 Dec): Gross, what came off it
 * and why, and Net — the same figure as the Net sales tile. Built by
 * `salesBreakdown`; this only draws it. One row per line, label left and
 * amount right, so it reads down like a receipt on a 320 px phone.
 */
function SalesBreakdownCard({ breakdown, classic = false }: { breakdown: Breakdown; classic?: boolean }) {
  return (
    <section
      aria-label="Gross to net sales"
      // Classic: its own card (rounded-xl, as its listing cards); the rows are the same.
      className={classic ? 'bg-raised border border-line2 rounded-xl px-3 py-2.5' : 'bg-raised border border-line2 rounded-[20px] px-3.5 py-3'}
    >
      <dl className="md:max-w-md grid grid-cols-[minmax(0,1fr)_auto_auto] gap-x-2.5 gap-y-1.5 items-baseline text-[13px]">
        {breakdown.rows.map((r) => {
          const total = r.key === 'gross' || r.key === 'net'
          const tone = total ? 'font-semibold text-fg' : 'text-fg2'
          return (
            <div key={r.key} data-row={r.key} className="contents">
              {r.key === 'net' && <span aria-hidden="true" className="col-span-3 border-t border-line2" />}
              {/* Wraps rather than truncates: at 320 px with a seven-figure amount
                  "Return pending 1.5%" takes two lines, and that is the honest fit. */}
              <dt className={`min-w-0 break-words ${tone}`}>
                {r.label}
                {/* One piece: at 320 px with seven-figure amounts "6.4%" broke as "6.4" / "%". */}
                {r.pct && (
                  <span className="ml-1.5 inline-block whitespace-nowrap text-xs font-normal text-muted tabular-nums">
                    {r.pct}
                  </span>
                )}
              </dt>
              <dd className="text-xs text-muted tabular-nums text-right whitespace-nowrap">
                {r.units.toLocaleString('en-SG')} {r.units === 1 ? 'unit' : 'units'}
              </dd>
              <dd className={`tabular-nums text-right whitespace-nowrap ${tone}`}>{r.amount}</dd>
            </div>
          )
        })}
      </dl>
      {/* The same width as the rows on an iPad, so the card reads as one column. */}
      {classic ? (
        // Classic: the note behind a tap. Six lines of it at 320 px pushed
        // Sheerah's listings two screens down (review, 7 Dec).
        <details className="mt-1 md:max-w-md">
          <summary className="min-h-11 flex items-center text-xs text-muted cursor-pointer">What these figures mean</summary>
          <p className="text-[11px] leading-snug text-faint">{breakdown.note}</p>
        </details>
      ) : (
        <p className="mt-2 md:max-w-md text-[11px] leading-snug text-faint">{breakdown.note}</p>
      )}
    </section>
  )
}

/** A count for a stat tile, grouped as the breakdown groups it: "10,200". */
export function countText(n: number): string {
  return (Number.isFinite(n) ? n : 0).toLocaleString('en-SG')
}

/**
 * "gross $2,010.00" on a listing card when some of what was ordered did not
 * stay sold; '' otherwise, and from a backend that sends no ordered_value.
 * The units that went where are already on the same line (cancelled,
 * refunded…), so this is only the money they took with them.
 */
export function grossHint(l: ListingTotals): string {
  if (typeof l.ordered_value !== 'number' || !Number.isFinite(l.ordered_value)) return ''
  return Math.round(l.ordered_value * 100) > Math.round(l.revenue * 100) ? `gross ${money(l.ordered_value)}` : ''
}

/** Studio's big title for a preset: "Tonight" for a stream still going. */
const STUDIO_TITLES: Record<string, string> = {
  'Last 6 hours (to now)': 'Tonight',
  'Last night 6pm–6am': 'Last night',
}
/** And the words on its range button, as in the design canvas. */
const STUDIO_CHIPS: Record<string, string> = {
  'Last 6 hours (to now)': 'Last 6 hours · to now',
}

/**
 * What a listing's sold units cost us (Studio, 29 Nov), from the cost typed
 * on each variation. SGD, USD and CNY are never added together: 'mixed'
 * shows each currency's part ("cost S$10.00 + CN¥52.00"), or, from an older
 * backend that sends only the SGD part, that part and "some USD". Units with
 * no cost typed are counted aloud in amber, because a purchase order short of
 * a cost is short of money.
 */
export function costNote(l: ListingTotals): { text: string; cls: string }[] {
  if (!l.units) return []
  const c = l.cost_total
  if (!c || (c.amount === 0 && c.costed_units === 0)) return [{ text: 'no costs typed', cls: 'text-warn' }]
  const fmt = (cur: string, v: number) =>
    `${COST_SYMBOL[costCurrencyOf(cur)]}${v.toLocaleString('en-SG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
  const parts =
    c.currency === 'mixed' && c.amounts
      ? COST_CURRENCIES.filter((k) => c.amounts?.[k] !== undefined).map((k) => fmt(k, c.amounts![k]!))
      : null
  const out = [{ text: `cost ${parts && parts.length ? parts.join(' + ') : fmt(c.currency, c.amount)}`, cls: 'text-fg' }]
  if (c.currency === 'mixed' && !(parts && parts.length)) out.push({ text: 'some USD', cls: 'text-muted' })
  const missing = (c.units || l.units) - c.costed_units
  if (missing > 0) out.push({ text: `${missing} without cost`, cls: 'text-warn' })
  return out
}

function CostNote({ l }: { l: ListingTotals }) {
  return (
    <>
      {costNote(l).map((p) => (
        <span key={p.text}>
          {' · '}
          <span className={p.cls}>{p.text}</span>
        </span>
      ))}
    </>
  )
}

/** "4 Sep" from "2026-09-04" — the year is noise in a chip. */
function shortDate(iso: string): string {
  const [, month, day] = iso.split('-')
  if (!month || !day) return iso
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
  return `${Number(day)} ${months[Number(month) - 1] ?? month}`
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1">
      <p className="text-xs text-muted">{label}</p>
      {children}
    </div>
  )
}


/**
 * What the factory has to supply, by variation.
 *
 * Grouped rather than listed per order: two hundred order rows is not a
 * purchase order, and "A7 × 14" is. Scrolls inside its own container so a
 * long run cannot push the page sideways on a phone.
 */
function VariationTable({ detail, grouped = false }: { detail: ListingOrders; grouped?: boolean }) {
  // Classic groups thousands ("$2,394.55") as its totals do; Studio's
  // drill-down is left exactly as it was.
  const amount = (n: number) => (grouped ? money(n) : `$${n.toFixed(2)}`)
  return (
    <div className="space-y-2">
      <div className="overflow-x-auto -mx-1 px-1">
        <table className="w-full text-xs">
          <thead>
            <tr className="text-faint text-left">
              <th className="font-normal pb-1.5 pr-3">SKU</th>
              <th className="font-normal pb-1.5 pr-3">Variation</th>
              {/* "Sold" rather than "Units", because the column carries two
                  figures and only one of them is what a factory is paid. */}
              <th className="font-normal pb-1.5 pr-3 text-right">Sold</th>
              <th className="font-normal pb-1.5 text-right">Revenue</th>
            </tr>
          </thead>
          <tbody>
            {detail.variations.map((v) => (
              <tr key={v.seller_sku || v.variation} className="border-t border-hair">
                <td className="py-1.5 pr-3 font-mono text-identifier whitespace-nowrap">
                  {v.seller_sku || '—'}
                </td>
                <td className="py-1.5 pr-3 text-muted">{v.variation}</td>
                {/**
                  * Each number says what it is, in the cell.
                  *
                  * It read "2 (+1)", and Brien asked whether that meant three
                  * sold with one cancelled netting two, or two sold with one
                  * cancelled netting one. It is the second — the counters are
                  * disjoint, a unit lands in one or the other, and `units` was
                  * never the larger figure. But "+" reads as an addition, and
                  * on the column a factory is paid from, having to work out
                  * which reading applies is a defect rather than a nuance.
                  *
                  * The table already scrolls sideways on a phone, so the width
                  * costs almost nothing and buys an unmisreadable number.
                  */}
                <td className="py-1.5 pr-3 text-right whitespace-nowrap">
                  <span className="text-fg">{v.units} sold</span>
                  {v.unsold_units > 0 && (
                    <span className="text-warn/70"> · {unsoldText(v.unsold_units, v)}</span>
                  )}
                  {bucketText(tallyOf(v)) && (
                    <span className="text-warn/70"> · {bucketText(tallyOf(v))}</span>
                  )}
                </td>
                <td className={`py-1.5 text-right text-fg2${grouped ? ' whitespace-nowrap' : ''}`}>{amount(v.revenue)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-xs text-faint">
        {detail.total_units} units across {detail.order_count} orders · {amount(detail.total_revenue)}
        {tallyOf(detail.totals).ordered_units > tallyOf(detail.totals).sold_units && (
          // No longer explaining a notation — the cells say it themselves. This
          // says the one thing the cells cannot: that the buckets never overlap,
          // and that the sold figure is what is left after all of them.
          <span className="text-ghost">
            {' '}
            · {tallyOf(detail.totals).ordered_units} ordered, of which{' '}
            {tallyOf(detail.totals).ordered_units - tallyOf(detail.totals).sold_units} did not
            stick
          </span>
        )}
      </p>
    </div>
  )
}
