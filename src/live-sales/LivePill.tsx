import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { api, type LiveRoom, type LiveSales } from '../lib/api'
import { useAutoRefresh } from '../hooks/useAutoRefresh'
import { useOnlineStatus } from '../hooks/useOnlineStatus'
import { useDismiss } from '../ui/useDismiss'
import Icon from '../ui/Icon'
import { continuedFrom, useLiveListing } from './liveListing'
import {
  compactMoney,
  isUnknownAction,
  listedBy,
  liveRooms,
  money,
  pickMine,
  pillView,
  sgtClock,
} from './liveSales'

/**
 * How much this phone's LIVE has sold, in the top bar (Brien, 29 Nov).
 *
 * Read, not tapped for: it sits beside the shop picker so it can be glanced at
 * mid-sentence on air. A tap opens the detail: this stream, the other LIVE
 * rooms on the shop (Ashleah's, in India) kept apart, and what was bought
 * outside any LIVE. Hidden whenever there is nothing honest to show: no
 * sales, offline, or a backend pasted before the action existed.
 */

/** The backend pulls orders from TikTok every minute; asking faster shows nothing new. */
const POLL_MS = 60_000
const STALE_ON_RETURN_MS = 30_000
/** A backend without `liveSales` is asked again this rarely, in case it was pasted meanwhile. */
const UNSUPPORTED_RETRY_MS = 30 * 60_000
/**
 * Nothing selling in any room: ask every five minutes instead of every one.
 * The pill sits on every tab, so an app left open overnight should not read
 * the orders sheet sixty times an hour for nothing (review, 29 Nov).
 */
const QUIET_POLL_MS = 5 * 60_000

export default function LivePill({ shopId }: { shopId: string }) {
  const online = useOnlineStatus()
  const listingId = useLiveListing(shopId)
  const [data, setData] = useState<LiveSales | null>(null)
  const [unsupported, setUnsupported] = useState(false)
  const [open, setOpen] = useState(false)
  const [reading, setReading] = useState(false)
  /** Re-rendered once a minute so the pulse stops ten minutes after the last sale. */
  const [now, setNow] = useState(() => Date.now())

  const asked = useRef(0)
  const lastGood = useRef(0)
  const lastTry = useRef(0)
  const loading = useRef(0)
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  const read = useCallback(async () => {
    if (!shopId) return
    const n = ++asked.current
    loading.current++
    setReading(true)
    try {
      const d = await api.liveSales(shopId, listingId || undefined)
      // An answer for another shop or listing, overtaken by a newer ask.
      if (!alive.current || n !== asked.current) return
      // An answer without a rooms list (an older or broken backend, a proxy
      // page) is treated as no answer. Reading `.rooms` off it crashed the
      // whole app, header and all, since the pill is on every screen.
      if (!d || !Array.isArray(d.rooms)) {
        setUnsupported(true)
        setData(null)
        return
      }
      lastGood.current = Date.now()
      setData(d)
      setUnsupported(false)
      setNow(Date.now())
    } catch (e: unknown) {
      // Silent on purpose: the pill is a glance, not a screen with an error
      // banner. Figures already on screen stay; an old backend hides it.
      if (alive.current && n === asked.current && isUnknownAction(e)) {
        setUnsupported(true)
        setData(null)
      }
    } finally {
      lastTry.current = Date.now()
      loading.current--
      if (alive.current) setReading(loading.current > 0)
    }
  }, [shopId, listingId])

  // A new shop or a new listing is a different question: drop the old answer.
  useEffect(() => {
    setData(null)
    setOpen(false)
    lastGood.current = 0
    if (online) void read()
    // `online` deliberately left out: coming back online is the poller's
    // wake-up, not a reason to forget the figures.
  }, [read])

  useAutoRefresh({
    enabled: !!shopId && online,
    everyMs: unsupported ? UNSUPPORTED_RETRY_MS : data && data.rooms.length === 0 && !(data.listing && data.listing.units > 0) ? QUIET_POLL_MS : POLL_MS,
    staleAfterMs: unsupported ? UNSUPPORTED_RETRY_MS : STALE_ON_RETURN_MS,
    lastGoodAt: () => (unsupported ? lastTry.current : lastGood.current),
    busy: () => loading.current > 0,
    read,
  })

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60_000)
    return () => clearInterval(t)
  }, [])

  // The listings this one continues are the same stream (29 Nov audit). Read
  // again with each answer, since the continuation is remembered when its
  // first piece is pushed, which may be after it was opened.
  const also = useMemo(() => continuedFrom(listingId), [listingId, data])
  const view = pillView(data, listingId, now, also)
  if (!online || unsupported || view.kind === 'hidden' || !data) return null

  let full: string
  let short: string
  let name: string
  if (view.kind === 'live') {
    full = `${money(view.sales)} · ${view.units} sold`
    short = `${compactMoney(view.sales)} · ${view.units}`
    name = `Live sales: ${money(view.sales)}, ${view.units} sold in your LIVE`
  } else if (view.kind === 'listing') {
    full = `${money(view.sales)} · ${view.units} sold`
    short = `${compactMoney(view.sales)} · ${view.units}`
    name = `Sales on this listing: ${money(view.sales)}, ${view.units} sold`
  } else {
    full = `${view.count} LIVE room${view.count === 1 ? '' : 's'}`
    short = `${view.count} LIVE`
    name = `Live sales: ${view.count} LIVE room${view.count === 1 ? '' : 's'} selling, none on your listing`
  }

  return (
    <>
      <button
        onClick={() => setOpen(true)}
        aria-label={`${name}. Show details`}
        title={name}
        className="h-11 min-w-11 shrink inline-flex items-center"
      >
        <span className="h-8 max-w-full px-2.5 inline-flex items-center gap-1.5 rounded-full bg-raised border border-line text-xs text-fg whitespace-nowrap overflow-hidden tabular-nums">
          {view.kind === 'live' && (
            <span className="relative inline-flex w-2 h-2 shrink-0" aria-hidden="true">
              {view.fresh && (
                <span className="absolute inset-0 rounded-full bg-bad opacity-75 animate-ping" />
              )}
              <span className={`relative w-2 h-2 rounded-full ${view.fresh ? 'bg-bad' : 'bg-faint'}`} />
            </span>
          )}
          {/* The label only where there is room for it: on a small phone the
              dot already says LIVE, and the picker beside it must not be
              squeezed. */}
          {view.kind !== 'rooms' && (
            <span className="hidden min-[400px]:inline font-semibold text-muted">
              {view.kind === 'live' ? 'LIVE' : 'this listing'}
            </span>
          )}
          <span className="hidden min-[400px]:inline min-w-0 truncate">{full}</span>
          <span className="min-[400px]:hidden min-w-0 truncate">{short}</span>
        </span>
      </button>
      {open &&
        createPortal(
          <LiveSheet
            data={data}
            listingId={listingId}
            also={also}
            now={now}
            reading={reading}
            onRefresh={() => void read()}
            onClose={() => setOpen(false)}
          />,
          document.body,
        )}
    </>
  )
}

/**
 * The detail behind the pill.
 *
 * Portalled to the body: the header it opens from is blurred, and a blurred
 * parent becomes the box a `fixed` child is placed in, which would trap the
 * sheet inside the 44 px strip.
 */
function LiveSheet({
  data,
  listingId,
  also,
  now,
  reading,
  onRefresh,
  onClose,
}: {
  data: LiveSales
  listingId: string
  also: readonly string[]
  now: number
  reading: boolean
  onRefresh: () => void
  onClose: () => void
}) {
  useDismiss(onClose)
  const mine = data.room_ids_seen ? pickMine(data.rooms, listingId, also) : null
  const others = liveRooms(data.rooms).filter((r) => r !== mine && (r.units > 0 || r.sales > 0 || r.cancelled > 0))
  const outside = data.rooms.find((r) => !(r.room_id ?? '').trim())
  const fallback = !data.room_ids_seen && data.listing && data.listing.listing_id === listingId ? data.listing : null

  return (
    <div className="fixed inset-0 z-40 flex items-end sm:items-center justify-center" role="dialog" aria-modal="true" aria-label="Live sales">
      <button className="absolute inset-0 bg-scrim" onClick={onClose} aria-label="Close" />
      <div className="relative w-full sm:max-w-md max-h-[85dvh] overflow-y-auto bg-surface border-t sm:border border-line rounded-t-2xl sm:rounded-2xl p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] space-y-3">
        <div className="flex items-center gap-1">
          <h2 className="text-sm font-semibold text-fg flex-1">Live sales</h2>
          <button
            onClick={onRefresh}
            disabled={reading}
            className="min-h-11 min-w-11 inline-flex items-center justify-center rounded-lg text-fg2 disabled:opacity-50"
            aria-label="Check again"
            title="Check again"
          >
            <Icon name="refresh" size={20} className={reading ? 'animate-spin' : ''} />
          </button>
          <button
            onClick={onClose}
            className="min-h-11 min-w-11 -mr-1 inline-flex items-center justify-center text-muted"
            aria-label="Close"
          >
            <Icon name="close" size={20} />
          </button>
        </div>

        <section className="bg-raised border border-line2 rounded-xl p-3 space-y-2">
          <h3 className="text-xs font-semibold tracking-wide text-muted uppercase">Your stream</h3>
          {mine ? (
            <Figures
              sales={mine.sales}
              units={mine.units}
              orders={mine.orders}
              cancelled={mine.cancelled}
              started={sgtClock(mine.first_at, now)}
              last={sgtClock(mine.last_at, now)}
              by={listedBy(mine.listers)}
            />
          ) : fallback ? (
            <>
              <Figures
                sales={fallback.sales}
                units={fallback.units}
                orders={fallback.orders}
                cancelled={fallback.cancelled}
                started={sgtClock(fallback.first_at, now)}
              />
              <p className="text-xs text-warn">
                This listing, whichever LIVE it sold in: TikTok has not sent LIVE rooms yet.
              </p>
            </>
          ) : (
            <p className="text-sm text-muted">
              {listingId
                ? 'No LIVE has sold your listing yet.'
                : 'Open your listing in the Listing tab and this counts its LIVE.'}
            </p>
          )}
        </section>

        {data.room_ids_seen && (
          <section className="space-y-2">
            <h3 className="text-xs font-semibold tracking-wide text-muted uppercase px-0.5">
              Other LIVE rooms in the last 12 h
            </h3>
            {others.length === 0 ? (
              <p className="text-sm text-faint px-0.5">None</p>
            ) : (
              <ul className="space-y-1.5">
                {others.map((r) => (
                  <OtherRoom key={r.room_id} room={r} now={now} />
                ))}
              </ul>
            )}
          </section>
        )}

        {outside && (outside.units > 0 || outside.sales > 0) && (
          <p className="text-sm text-fg2 px-0.5">
            Not in a LIVE: <span className="text-fg tabular-nums">{money(outside.sales)}</span> ·{' '}
            {outside.units} sold
          </p>
        )}

        <div className="text-xs text-faint space-y-1 px-0.5">
          <p>Kept orders at what buyers paid; TikTok&rsquo;s GMV counts every order placed, so it reads higher.</p>
          <p>
            Updated 1-2 min behind TikTok
            {data.checked_at ? ` · checked ${sgtClockFromIso(data.checked_at)} SGT` : ''}
          </p>
        </div>
      </div>
    </div>
  )
}

function Figures({
  sales,
  units,
  orders,
  cancelled,
  started,
  last,
  by,
}: {
  sales: number
  units: number
  orders: number
  cancelled: number
  started: string
  last?: string
  by?: string
}) {
  const row = (label: string, value: string, cls = 'text-fg') => (
    <div className="flex items-baseline justify-between gap-3">
      <dt className="text-sm text-muted">{label}</dt>
      <dd className={`text-sm tabular-nums ${cls}`}>{value}</dd>
    </div>
  )
  return (
    <dl className="space-y-1">
      {row('Sales', money(sales), 'text-fg font-semibold')}
      {row('Items sold', String(units))}
      {row('Orders', String(orders))}
      {row('Cancelled', String(cancelled), cancelled > 0 ? 'text-warn' : 'text-fg')}
      {started && row('Started', `${started} SGT`)}
      {last && row('Last sale', `${last} SGT`)}
      {by && <p className="text-xs text-faint pt-0.5">{by}</p>}
    </dl>
  )
}

function OtherRoom({ room, now }: { room: LiveRoom; now: number }) {
  const by = listedBy(room.listers)
  return (
    <li className="bg-raised border border-line2 rounded-xl px-3 py-2">
      <div className="flex items-baseline gap-2">
        <p className="text-sm text-fg font-semibold tabular-nums flex-1 min-w-0 truncate">{money(room.sales)}</p>
        <p className="text-sm text-fg2 shrink-0">{room.units} sold</p>
      </div>
      <p className="text-xs text-faint mt-0.5">
        {by || 'LIVE room'}
        {room.last_at ? ` · last sale ${sgtClock(room.last_at, now)} SGT` : ''}
        {room.cancelled > 0 ? ` · ${room.cancelled} cancelled` : ''}
      </p>
    </li>
  )
}

/** checked_at is an ISO instant; shown as the Singapore clock. */
function sgtClockFromIso(iso: string): string {
  const t = Date.parse(iso)
  if (!Number.isFinite(t)) return ''
  return new Date(t).toLocaleTimeString('en-SG', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: 'Asia/Singapore',
  })
}
