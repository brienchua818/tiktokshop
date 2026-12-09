import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api, ApiError, type HideListingResult, type ListingMove, type ListingStock, type TikTokProduct } from '../lib/api'
import type { Listing, Shop } from '../types'
import { MAX_SKUS_PROVEN } from '../lib/tiktok-rules'
import ListingDetail from './ListingDetail'
import { useDismiss } from '../ui/useDismiss'
import Icon from '../ui/Icon'
import PasteButton, { listingIdFrom } from '../ui/PasteButton'
import { useSkin } from '../lib/skin'
import { leaveCameraScreens } from '../capture/warmCamera'
import ListingRow, { type RowActions, type RowMode } from './ListingRow'
import { ArrangeHeader, BarSpace, HideManyDialog, ListToolbar, SelectionBar, SortSheet, UndoToast } from './ListTools'
import {
  SALES_SINCE,
  applyMoves,
  keepShown,
  moveTo,
  readSort,
  saveSort,
  sgtToday,
  sharedOrder,
  sortListings,
  toggleAll,
  toggleOne,
  withPositions,
  type SoldIndex,
  type SortMode,
  type StockIndex,
} from './listOrder'
import { useDragReorder } from './useDragReorder'

/**
 * Pick the factory livestream to list against, or add a new one.
 *
 * Each row is one livestream at one factory, keyed by the TikTok listing id —
 * which is also the only place the business currently records which factories
 * are livestreamed from.
 *
 * Since 9 Dec (Brien: "hide multiple listings at once, re-order the listings,
 * and maybe even have a sort feature") the list has three modes: open (as it
 * always was), Select (tick several, hide them in one go, Undo) and Arrange
 * (the team's shared order, by drag or by the arrow buttons). Sorting is a
 * view on this phone only; see listOrder.ts.
 */
export default function LiveListing({
  shop,
  onQueueChange,
}: {
  shop: Shop
  onQueueChange: () => void
}) {
  const [listings, setListings] = useState<Listing[]>([])
  // The listing open, with the brand it was picked under (29 Nov audit). The
  // effect below clears it on a brand change, but a parent's effect runs after
  // its children's: for one commit ListingDetail had the new shop and the old
  // listing, and remembered that listing as the new brand's live listing,
  // which sent that brand's LIVE pill looking in the wrong room. A pick from
  // another brand is never rendered at all now.
  const [pick, setPick] = useState<{ shopId: string; listing: Listing } | null>(null)
  const selected = pick && pick.shopId === shop.shop_id ? pick.listing : null
  const setSelected = (listing: Listing | null) =>
    setPick(listing ? { shopId: shop.shop_id, listing } : null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [adding, setAdding] = useState(false)
  // Taking a listing off this list (Brien, 29 Nov). Not off TikTok: the
  // product, its orders and the exports are untouched.
  const [hiding, setHiding] = useState<Listing | null>(null)
  const [busyId, setBusyId] = useState('')
  const [showRemoved, setShowRemoved] = useState(false)
  // Studio leads each card with the name and says "Hide" in words; Classic is
  // unchanged.
  const studio = useSkin() === 'studio'
  // A failed remove or put back, shown where it was tapped: the page's own
  // error line is at the top, off screen on a phone with a long list.
  const [actionError, setActionError] = useState<{ id: string; text: string } | null>(null)

  // ── Select, Arrange, Sort (9 Dec) ──
  const [mode, setMode] = useState<RowMode>('open')
  const [picked, setPicked] = useState<Set<string>>(() => new Set())
  const [askHideMany, setAskHideMany] = useState(false)
  const [hidingMany, setHidingMany] = useState(false)
  const [hideManyError, setHideManyError] = useState('')
  const [toast, setToast] = useState<{ text: string; detail: string; undo: string[] } | null>(null)
  const [undoing, setUndoing] = useState(false)
  const [sort, setSortState] = useState<SortMode>(readSort)
  const [sorting, setSorting] = useState(false)
  // "Most sold": units per listing, all time, from the Orders summary. Asked
  // for only when that sort is picked.
  const [sold, setSold] = useState<{ shopId: string; index: SoldIndex } | null>(null)
  const [soldNote, setSoldNote] = useState('')
  // "Low stock": from the same TikTok reads that refresh the names. Null when
  // the backend did not send it (older backend), or before it arrives.
  const [stock, setStock] = useState<{ shopId: string; index: StockIndex; lowAt: number } | null>(null)
  const [stockAsked, setStockAsked] = useState<'waiting' | 'old' | 'done'>('waiting')
  const [arrangeError, setArrangeError] = useState('')
  const [saving, setSaving] = useState(0)
  const [announce, setAnnounce] = useState('')
  const listRef = useRef<HTMLUListElement>(null)
  /**
   * Hides, put-backs and Undo on their way (`busyWrites`), and a count of
   * every write this phone has started (`writeSeq`, Arrange saves included).
   * A quiet refresh started before a write must not land after it: its rows
   * were read before the write, so they would put a hidden listing back on
   * screen (or an undone one off it).
   */
  const busyWrites = useRef(0)
  const writeSeq = useRef(0)
  const startWrite = () => {
    busyWrites.current++
    writeSeq.current++
  }
  const endWrite = () => {
    busyWrites.current--
  }
  const modeRef = useRef<RowMode>('open')
  modeRef.current = mode

  const setSort = (next: SortMode) => {
    setSortState(next)
    saveSort(next)
  }

  const shown = useMemo(() => listings.filter((l) => !l.hidden_at), [listings])
  const removed = listings.filter((l) => l.hidden_at)
  const soldIndex = sold && sold.shopId === shop.shop_id ? sold.index : null
  const stockIndex = stock && stock.shopId === shop.shop_id ? stock.index : null
  // Arrange always works on the team's order, whatever the sort.
  const view = useMemo(
    () => sortListings(shown, mode === 'arrange' ? 'mine' : sort, { sold: soldIndex, stock: stockIndex }),
    [shown, sort, mode, soldIndex, stockIndex],
  )
  const viewIds = useMemo(() => view.map((l) => l.listing_id), [view])
  const pickedShown = useMemo(() => keepShown(picked, viewIds), [picked, viewIds])

  async function setHidden(listing: Listing, hidden: boolean) {
    setBusyId(listing.listing_id)
    setActionError(null)
    startWrite()
    try {
      const row = await api.hideListing(listing.listing_id, hidden)
      setListings((was) =>
        was.map((l) =>
          l.listing_id === listing.listing_id
            ? { ...l, hidden_at: row.hidden_at || null, hidden_by: row.hidden_by || null }
            : l,
        ),
      )
      setHiding(null)
    } catch (e) {
      const text = e instanceof ApiError ? e.display : String(e)
      // An older backend answers "unknown action": say what fixes it. The
      // sheet stays open on a failed remove, with the reason in it.
      setActionError({
        id: listing.listing_id,
        text: /unknown action/i.test(text) ? 'Removing listings needs the updated backend. Ask Brien to paste it.' : text,
      })
    } finally {
      endWrite()
      setBusyId('')
    }
  }

  /**
   * Hide or put back several at once: one backend call, a result per listing.
   * A backend from before 9 Dec does not know the action; the same change is
   * then made one listing at a time through the single remove, which it does
   * know, so the person gets the same result either way.
   */
  async function setManyHidden(ids: string[], hidden: boolean): Promise<HideListingResult[]> {
    try {
      return (await api.hideListings(ids, hidden)).results
    } catch (e) {
      const text = e instanceof ApiError ? e.display : String(e)
      if (!/unknown action/i.test(text)) throw e
      const out: HideListingResult[] = []
      for (const id of ids) {
        try {
          const row = await api.hideListing(id, hidden)
          out.push({ listing_id: id, ok: true, hidden_at: row.hidden_at, hidden_by: row.hidden_by })
        } catch (err) {
          out.push({ listing_id: id, ok: false, error: err instanceof ApiError ? err.display : String(err) })
        }
      }
      return out
    }
  }

  const applyHidden = (results: HideListingResult[]) => {
    const got = new Map(results.filter((r) => r.ok).map((r) => [r.listing_id, r]))
    setListings((was) =>
      was.map((l) => {
        const r = got.get(l.listing_id)
        return r ? { ...l, hidden_at: r.hidden_at || null, hidden_by: r.hidden_by || null } : l
      }),
    )
  }

  async function hideMany() {
    const ids = viewIds.filter((id) => pickedShown.has(id))
    if (!ids.length) return
    setHidingMany(true)
    setHideManyError('')
    startWrite()
    try {
      const results = await setManyHidden(ids, true)
      applyHidden(results)
      const failed = results.filter((r) => !r.ok)
      // Only what THIS press hid is undone: one already hidden stays hidden.
      const undo = results.filter((r) => r.ok && !r.unchanged).map((r) => r.listing_id)
      const done = results.filter((r) => r.ok).length
      if (done === 0) {
        setHideManyError(failed.map((r) => (r.code ? `[${r.code}] ` : '') + (r.error || 'Not hidden')).slice(0, 2).join(' · '))
        return
      }
      setAskHideMany(false)
      if (failed.length) {
        // The ones that failed stay ticked, so another try is one tap.
        setPicked(new Set(failed.map((r) => r.listing_id)))
      } else {
        setPicked(new Set())
        setMode('open')
      }
      setToast({
        text: `${done} listing${done === 1 ? '' : 's'} hidden · still on TikTok`,
        detail: failed[0]
          ? `${failed.length} could not be hidden: ${failed[0].code ? `[${failed[0].code}] ` : ''}${failed[0].error || ''}`
          : '',
        undo,
      })
    } catch (e) {
      setHideManyError(e instanceof ApiError ? e.display : String(e))
    } finally {
      endWrite()
      setHidingMany(false)
    }
  }

  async function undoHide() {
    if (!toast?.undo.length) return
    setUndoing(true)
    startWrite()
    try {
      const results = await setManyHidden(toast.undo, false)
      applyHidden(results)
      const failed = results.filter((r) => !r.ok)
      setToast(
        failed.length
          ? { text: `${failed.length} could not be put back`, detail: 'Put them back from Removed below.', undo: [] }
          : null,
      )
    } catch (e) {
      setToast({ text: 'Could not undo', detail: (e instanceof ApiError ? e.display : String(e)) + ' Put them back from Removed below.', undo: [] })
    } finally {
      endWrite()
      setUndoing(false)
    }
  }
  const closeToast = useCallback(() => setToast(null), [])

  /**
   * Save one move of the team's order. The list moves at once; the save goes
   * after it, one at a time in the order they were made, and the order the
   * backend answers with is taken only once nothing newer is waiting (so a
   * quick second move is not undone by the first one's answer). On a refusal
   * the list goes back to what the backend last said.
   */
  const queue = useRef<Promise<void>>(Promise.resolve())
  const pending = useRef(0)
  const lastGood = useRef<Listing[] | null>(null)
  const listingsNow = useRef(listings)
  listingsNow.current = listings
  const saveMove = useCallback(
    (move: ListingMove) => {
      const shopId = shop.shop_id
      setArrangeError('')
      // What to go back to if the save is refused: the list before the first
      // of the moves still on their way.
      if (pending.current === 0) lastGood.current = listingsNow.current
      writeSeq.current++
      setListings((was) => {
        const order = sharedOrder(was).map((l) => l.listing_id)
        return withPositions(was, applyMoves(order, [move]))
      })
      pending.current++
      setSaving((n) => n + 1)
      queue.current = queue.current.then(async () => {
        try {
          const res = await api.reorderListings(shopId, [move])
          if (pending.current === 1) {
            lastGood.current = null
            setListings((was) => withPositions(was, res.order))
          } else {
            // More moves still to save: this one is in the sheet now, so a
            // later refusal goes back to the order the backend just gave,
            // not to the list from before this move.
            lastGood.current = withPositions(listingsNow.current, res.order)
          }
        } catch (e) {
          const text = e instanceof ApiError ? e.display : String(e)
          setArrangeError(
            /unknown action/i.test(text) ? 'Arranging needs the updated backend. Ask Brien to paste it. The order was not saved.' : `Not saved: ${text}`,
          )
          if (lastGood.current) {
            const back = lastGood.current
            setListings(() => back)
          }
          lastGood.current = null
        } finally {
          pending.current--
          setSaving((n) => n - 1)
        }
      })
    },
    [shop.shop_id],
  )

  const nameOf = useCallback(
    (id: string) => {
      const l = listings.find((x) => x.listing_id === id)
      return l?.product_name || id
    },
    [listings],
  )

  const drag = useDragReorder({
    container: listRef,
    // Above the tab bar on a phone.
    bottomInset: 64,
    onMove: ({ id, to }) => setAnnounce(`${nameOf(id)}: position ${to + 1} of ${viewIds.length}`),
    onDrop: (id, to) => {
      const move = moveTo(viewIds, id, to)
      if (move) {
        saveMove(move)
        setAnnounce(`${nameOf(id)} moved to position ${to + 1} of ${viewIds.length}`)
      }
    },
  })

  /**
   * What each row can do. Built once and reading the latest list through refs,
   * so a row's props change only when ITS listing, mode or tick does: with a
   * new object here on every save, all 150 rows would redraw for each one.
   */
  /**
   * The click a long press leaves behind when the finger lifts. Selecting
   * takes Copy and the toolbar out of each Classic row, so the rows shrink
   * and the one under the resting finger is usually a different one by then:
   * a per-row guard missed it, and a press ticked two listings (iPhone,
   * Classic). So it is swallowed here, for the whole page: the first click
   * after a long press, if it comes within 400ms of the finger lifting.
   */
  const afterLongPress = useRef<{ until: number } | null>(null)
  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      const s = afterLongPress.current
      if (!s) return
      afterLongPress.current = null
      if (Date.now() > s.until) return
      e.preventDefault()
      e.stopPropagation()
    }
    const onLift = () => {
      const s = afterLongPress.current
      if (s && s.until === Infinity) s.until = Date.now() + 400
    }
    document.addEventListener('click', onClick, true)
    document.addEventListener('pointerup', onLift, true)
    document.addEventListener('pointercancel', onLift, true)
    return () => {
      document.removeEventListener('click', onClick, true)
      document.removeEventListener('pointerup', onLift, true)
      document.removeEventListener('pointercancel', onLift, true)
    }
  }, [])

  const live = useRef({ viewIds, saveMove, nameOf, start: drag.start, shopId: shop.shop_id })
  live.current = { viewIds, saveMove, nameOf, start: drag.start, shopId: shop.shop_id }
  const actions = useMemo<RowActions>(
    () => ({
      open: (listing) => setPick({ shopId: live.current.shopId, listing }),
      askHide: (listing) => {
        setActionError(null)
        setHiding(listing)
      },
      toggle: (id) => setPicked((was) => toggleOne(was, id)),
      longPress: (id) => {
        afterLongPress.current = { until: Infinity }
        setMode('select')
        setPicked(new Set([id]))
      },
      dragStart: (e, id) => live.current.start(e, id),
      move: (id, where) => {
        const { viewIds: ids, saveMove: save, nameOf: name } = live.current
        const from = ids.indexOf(id)
        const to = where === 'top' ? 0 : where === 'up' ? from - 1 : from + 1
        const move = moveTo(ids, id, to)
        if (move) {
          save(move)
          setAnnounce(`${name(id)} moved to position ${Math.max(0, to) + 1} of ${ids.length}`)
        }
      },
    }),
    [],
  )

  // "Most sold": the Orders summary over all time, once per brand per visit
  // (and again after five minutes). The sort falls back to the team's order,
  // and says so, while it loads or if it fails.
  const soldAt = useRef(0)
  useEffect(() => {
    if (sort !== 'sold') return
    if (sold && sold.shopId === shop.shop_id && Date.now() - soldAt.current < 5 * 60_000) return
    let live = true
    setSoldNote('Loading sales…')
    api
      .orderSummary(shop.shop_id, { from_date: SALES_SINCE, from_time: '00:00', to_date: sgtToday(), to_time: '23:59' })
      .then((s) => {
        if (!live) return
        soldAt.current = Date.now()
        setSold({ shopId: shop.shop_id, index: new Map(s.listings.map((l) => [l.listing_id, l.sold_units ?? l.units ?? 0])) })
        setSoldNote('')
      })
      .catch((e: unknown) => live && setSoldNote(`Could not load sales (${e instanceof ApiError ? e.display : String(e)}). Showing My order.`))
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sort, shop.shop_id])

  const load = useCallback(() => {
    setLoading(true)
    setError('')
    // A failed load for this brand must not leave the last brand's listings
    // on screen under this one's name, where picking one would send SKUs to
    // the wrong shop.
    setListings([])
    setStockAsked('waiting')
    let current = true
    api
      .listings(shop.shop_id)
      .then((rows) => {
        if (!current) return
        setListings(rows)
        /**
         * Then TikTok's current names, behind the list rather than in front of
         * it. A rename in Seller Center used to stay invisible here for good.
         * A failure changes nothing: the names shown are the saved ones, and
         * an older backend without this action answers with a refusal that
         * is simply ignored. The same answer carries each listing's stock
         * (9 Dec), for the "Low stock" sort.
         */
        api
          .listingNames(shop.shop_id)
          .then(({ names, stock: levels, stock_low_at }) => {
            if (!current) return
            if (levels) {
              setStock({
                shopId: shop.shop_id,
                index: new Map(levels.map((s: ListingStock) => [s.listing_id, s])),
                lowAt: stock_low_at ?? 2,
              })
              setStockAsked('done')
            } else setStockAsked('old')
            if (!names?.length) return
            const fresh = new Map(names.map((n) => [n.listing_id, n.product_name]))
            setListings((was) =>
              was.map((l) => {
                const name = fresh.get(l.listing_id)
                return name && name !== l.product_name ? { ...l, product_name: name } : l
              }),
            )
          })
          .catch(() => {
            /* see above: the saved names stand */
            if (current) setStockAsked('old')
          })
      })
      .catch((e: unknown) => current && setError(e instanceof ApiError ? e.display : String(e)))
      .finally(() => current && setLoading(false))
    return () => {
      current = false
    }
  }, [shop.shop_id])

  /**
   * The team's latest order and hidden state, without blanking the list:
   * when this phone comes back to the list (from a listing, or from another
   * app), so a phone that sat on one listing for an hour sees what the others
   * arranged meanwhile. Never while this phone is selecting or arranging, and
   * never over a write still on its way or one started after the read: the
   * answer is dropped then (the next load brings it).
   */
  const refreshQuietly = useCallback(() => {
    const quiet = () => pending.current === 0 && busyWrites.current === 0 && modeRef.current === 'open'
    if (!quiet()) return
    const shopId = shop.shop_id
    const seq = writeSeq.current
    api
      .listings(shopId)
      .then((rows) => {
        if (!quiet() || writeSeq.current !== seq) return
        setListings((was) => {
          if (!was[0] || was[0].shop_id !== shopId) return was
          const names = new Map(was.map((l) => [l.listing_id, l.product_name]))
          // Keep a name already refreshed from TikTok over the saved one.
          return rows.map((r) => ({ ...r, product_name: names.get(r.listing_id) || r.product_name }))
        })
      })
      .catch(() => {
        /* the list on screen stands */
      })
  }, [shop.shop_id])
  useEffect(() => {
    const onShow = () => {
      if (document.visibilityState === 'visible' && modeRef.current === 'open') refreshQuietly()
    }
    document.addEventListener('visibilitychange', onShow)
    return () => document.removeEventListener('visibilitychange', onShow)
  }, [refreshQuietly])

  // Leaving the listing screens: a camera kept warm between shots
  // (capture/warmCamera.ts) is switched off rather than left to time out.
  useEffect(() => leaveCameraScreens, [])

  // The load in progress, whichever started it. "Try again" goes through here
  // too: it used to drop the cancel, so a slow retry for one brand could land
  // its listings on the next brand's screen.
  const cancelLoad = useRef<() => void>(() => {})
  const reload = useCallback(() => {
    cancelLoad.current()
    cancelLoad.current = load()
  }, [load])

  useEffect(() => {
    // Changing brand must clear the selection, or the next screen would show
    // one shop's listing under another shop's credentials.
    setSelected(null)
    setMode('open')
    setPicked(new Set())
    setToast(null)
    reload()
    return () => cancelLoad.current()
  }, [reload])

  if (selected) {
    return (
      <ListingDetail
        shop={shop}
        listing={selected}
        onBack={() => {
          setSelected(null)
          refreshQuietly()
        }}
        onQueueChange={onQueueChange}
      />
    )
  }

  const figureFor = (l: Listing): string => {
    if (mode === 'arrange') return ''
    if (sort === 'sold' && soldIndex) {
      const n = soldIndex.get(l.listing_id) ?? 0
      return `${n} sold`
    }
    if (sort === 'stock' && stockIndex) {
      const s = stockIndex.get(l.listing_id)
      if (!s) return 'Stock not read'
      return `${s.low} of ${s.variations} low · ${s.left} left`
    }
    return ''
  }

  const sortNote =
    mode !== 'open' && mode !== 'select'
      ? ''
      : sort === 'sold'
        ? soldNote
        : sort === 'stock'
          ? stockAsked === 'old'
            ? 'Stock levels need the updated backend. Showing My order.'
            : stockAsked === 'waiting'
              ? 'Reading stock from TikTok…'
              : `Stock read from TikTok for the top ${stockIndex?.size ?? 0}. Low = ${stock?.lowAt ?? 2} or fewer left.`
          : ''

  const allPicked = viewIds.length > 0 && viewIds.every((id) => pickedShown.has(id))
  const listDisabled = shown.length === 0

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2">
        <h1 className="text-lg font-semibold text-fg">Live Listing</h1>
        {/* Hidden on a phone: the button matters, the hint does not, and at
            430px the two fight for the same row. */}
        <span className="hidden sm:inline text-xs text-faint flex-1">
          Pick a listing to add items to
        </span>
        <span className="flex-1 sm:hidden" />
        <button
          onClick={() => setAdding(true)}
          className="text-xs px-3 py-1.5 bg-accent hover:bg-accent-hover text-fg rounded-lg transition-colors"
        >
          Add Listing
        </button>
      </div>

      {!shop.authorised && (
        <p className="text-sm text-warn bg-warn-tint border border-warn-line rounded-lg px-4 py-2">
          {shop.brand} is not connected to TikTok yet. Authorise it before listing.
        </p>
      )}

      {error && (
        <p className="text-sm text-bad bg-bad-tint border border-bad-line rounded-lg px-4 py-2">
          {error}
        </p>
      )}

      {loading ? (
        <p className="text-sm text-faint py-10 text-center">Loading…</p>
      ) : error && listings.length === 0 ? (
        /* A failed load is not an empty shop. Saying "No listings yet" here
           would state as fact something the app does not know — the call never
           answered — and invite someone to re-add a listing that is already
           there. Offer the retry instead. */
        <div className="py-10 text-center">
          <button
            onClick={reload}
            className="text-xs px-4 py-2 bg-accent hover:bg-accent-hover text-fg rounded-lg transition-colors"
          >
            Try again
          </button>
        </div>
      ) : shown.length === 0 && removed.length === 0 ? (
        <div className="py-10 text-center space-y-3">
          <p className="text-sm text-faint">No listings yet.</p>
          <button
            onClick={() => setAdding(true)}
            className="text-xs px-4 py-2 bg-accent hover:bg-accent-hover text-fg rounded-lg transition-colors"
          >
            Add one from {shop.brand}
          </button>
        </div>
      ) : (
        <>
          {mode === 'arrange' ? (
            <ArrangeHeader
              saving={saving > 0}
              onDone={() => {
                drag.cancel()
                setMode('open')
              }}
            />
          ) : mode === 'select' ? (
            <p className="text-xs text-muted min-h-11 flex items-center" data-testid="select-hint">
              Tap listings to select them. Hidden listings stay on TikTok.
            </p>
          ) : (
            <ListToolbar
              sort={sort}
              disabled={listDisabled}
              onSort={() => setSorting(true)}
              onArrange={() => {
                // Arrange is the team's order; any other sort is put back to it.
                if (sort !== 'mine') setSort('mine')
                setMode('arrange')
              }}
              onSelect={() => {
                setPicked(new Set())
                setMode('select')
              }}
            />
          )}
          {sortNote && <p className="text-xs text-faint -mt-2">{sortNote}</p>}
          {arrangeError && (
            <p role="alert" className="text-xs text-bad bg-bad-tint border border-bad-line rounded-lg px-3 py-2">
              {arrangeError}
            </p>
          )}
          <p className="sr-only" aria-live="assertive">{announce}</p>

          {shown.length === 0 ? (
            <p className="text-sm text-faint py-6 text-center">Every listing is in Removed below.</p>
          ) : (
            <ul ref={listRef} className="space-y-2">
              {view.map((listing, i) => (
                <ListingRow
                  key={listing.listing_id}
                  listing={listing}
                  mode={mode}
                  studio={studio}
                  selected={mode === 'select' && pickedShown.has(listing.listing_id)}
                  busy={busyId === listing.listing_id}
                  first={i === 0}
                  last={i === view.length - 1}
                  figure={figureFor(listing)}
                  actions={actions}
                />
              ))}
            </ul>
          )}

          {removed.length > 0 && mode !== 'arrange' && (
            <div className="pt-2">
              <button
                onClick={() => setShowRemoved((v) => !v)}
                aria-expanded={showRemoved}
                className="min-h-11 text-xs text-muted hover:text-fg"
              >
                {studio
                  ? showRemoved
                    ? 'Hide this section'
                    : `Hidden from this list (${removed.length}) · still on TikTok`
                  : showRemoved
                    ? 'Hide removed'
                    : `Removed (${removed.length})`}
              </button>
              {showRemoved && (
                <ul className="space-y-2 mt-1">
                  {removed.map((listing) => (
                    <li
                      key={listing.listing_id}
                      className="flex flex-wrap items-center gap-x-3 gap-y-1 border border-dashed border-line2 rounded-xl px-4 py-2"
                    >
                      <div className="flex-1 min-w-0">
                        <p className="text-sm text-muted truncate">
                          {listing.product_name || listing.listing_id}
                        </p>
                        {listing.hidden_by && (
                          <p className="text-xs text-faint">Removed by {listing.hidden_by}</p>
                        )}
                      </div>
                      <button
                        onClick={() => void setHidden(listing, false)}
                        disabled={busyId === listing.listing_id}
                        className="shrink-0 min-h-11 text-xs px-3 rounded-lg bg-chip2 text-fg disabled:opacity-50"
                      >
                        {busyId === listing.listing_id ? 'Putting back…' : 'Put back'}
                      </button>
                      {!hiding && actionError?.id === listing.listing_id && (
                        <p role="alert" className="basis-full text-xs text-bad">{actionError.text}</p>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
          {/* The bars below are fixed: the end of the list must still scroll clear of them. */}
          {(mode === 'select' || toast) && <BarSpace />}
        </>
      )}

      {mode === 'select' && (
        <SelectionBar
          count={pickedShown.size}
          allSelected={allPicked}
          busy={hidingMany}
          onAll={() => setPicked((was) => toggleAll(keepShown(was, viewIds), viewIds))}
          onCancel={() => {
            setPicked(new Set())
            setMode('open')
          }}
          onHide={() => {
            setHideManyError('')
            setAskHideMany(true)
          }}
        />
      )}

      {toast && (
        <UndoToast
          text={toast.text}
          detail={toast.detail}
          busy={undoing}
          raised={mode === 'select'}
          onUndo={toast.undo.length ? () => void undoHide() : null}
          onClose={closeToast}
        />
      )}

      {askHideMany && (
        <HideManyDialog
          listings={view.filter((l) => pickedShown.has(l.listing_id))}
          busy={hidingMany}
          error={hideManyError}
          onCancel={() => setAskHideMany(false)}
          onConfirm={() => void hideMany()}
        />
      )}

      {sorting && (
        <SortSheet
          sort={sort}
          onClose={() => setSorting(false)}
          onPick={(next) => {
            setSort(next)
            setSorting(false)
          }}
        />
      )}

      {hiding && (
        <HideDialog
          listing={hiding}
          busy={busyId === hiding.listing_id}
          error={actionError?.id === hiding.listing_id ? actionError.text : ''}
          onCancel={() => {
            setActionError(null)
            setHiding(null)
          }}
          onConfirm={() => void setHidden(hiding, true)}
        />
      )}

      {adding && (
        <AddListing
          shopId={shop.shop_id}
          onClose={() => setAdding(false)}
          onAdded={(listing) => {
            setAdding(false)
            // Adding one that was removed puts it back, so replace, not duplicate.
            setListings((prev) => [listing, ...prev.filter((l) => l.listing_id !== listing.listing_id)])
            setSelected(listing)
          }}
        />
      )}
    </div>
  )
}

/**
 * Confirm before taking a listing off the list. Not a deletion, so no red:
 * it says plainly what stays, and how to undo it.
 */
function HideDialog({
  listing,
  busy,
  error,
  onCancel,
  onConfirm,
}: {
  listing: Listing
  busy: boolean
  error: string
  onCancel: () => void
  onConfirm: () => void
}) {
  useDismiss(busy ? () => {} : onCancel)
  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-scrim px-4 pb-6 sm:pb-0"
      onClick={busy ? undefined : onCancel}
    >
      <div
        className="w-full max-w-sm bg-surface border border-line2 rounded-2xl p-5 space-y-3"
        role="dialog"
        aria-modal="true"
        onClick={(e) => e.stopPropagation()}
      >
        <p className="text-sm font-semibold text-fg">Remove from this list?</p>
        <p className="text-xs text-muted -mt-1">{listing.product_name || listing.listing_id}</p>
        <ul className="text-xs text-fg2 space-y-1.5 list-disc pl-4">
          <li>The product stays on TikTok, and buyers can still buy it.</li>
          <li>Its orders and exports are not affected.</li>
          <li>Removed for everyone using the app. Put it back any time from Removed.</li>
        </ul>
        {error && <p role="alert" className="text-xs text-bad">{error}</p>}
        <div className="flex gap-2 pt-1">
          <button
            onClick={onCancel}
            disabled={busy}
            className="flex-1 min-h-11 rounded-lg border border-line3 text-sm text-fg"
          >
            Keep it
          </button>
          <button
            onClick={onConfirm}
            disabled={busy}
            className="flex-1 min-h-11 rounded-lg bg-accent hover:bg-accent-hover disabled:opacity-50 text-sm text-fg font-medium"
          >
            {busy ? 'Removing…' : 'Remove'}
          </button>
        </div>
      </div>
    </div>
  )
}

function AddListing({
  shopId,
  onClose,
  onAdded,
}: {
  shopId: string
  onClose: () => void
  onAdded: (listing: Listing) => void
}) {
  useDismiss(onClose)
  const [products, setProducts] = useState<TikTokProduct[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [filter, setFilter] = useState('')
  const [busyId, setBusyId] = useState('')
  // The id box is the fallback, not the front door. A product too new to
  // appear, or a search that will not load, still has to be addable.
  const [byHand, setByHand] = useState(false)
  const [listingId, setListingId] = useState('')

  useEffect(() => {
    let cancelled = false
    api
      .tiktokProducts(shopId)
      .then((r) => !cancelled && setProducts(r.products))
      .catch((e: unknown) => {
        if (cancelled) return
        setError(e instanceof ApiError ? e.display : String(e))
        // Nothing to pick from is a dead end, so open the fallback rather than
        // leaving someone looking at an error with no way forward.
        setByHand(true)
      })
      .finally(() => !cancelled && setLoading(false))
    return () => {
      cancelled = true
    }
  }, [shopId])

  async function add(id: string, name?: string) {
    setBusyId(id)
    setError('')
    try {
      onAdded(await api.addListing(shopId, id, name))
    } catch (e: unknown) {
      setError(e instanceof ApiError ? e.display : String(e))
    } finally {
      setBusyId('')
    }
  }

  async function submitTyped() {
    const id = listingId.trim()
    if (!/^\d{6,}$/.test(id)) {
      setError('That does not look like a TikTok listing ID — it should be digits only.')
      return
    }
    await add(id)
  }

  const needle = filter.trim().toLowerCase()
  const shown = needle
    ? products.filter(
        (p) =>
          p.product_name.toLowerCase().includes(needle) || p.listing_id.includes(needle),
      )
    : products

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-scrim"
      onClick={onClose}
    >
      <div
        className="bg-surface border border-line rounded-t-2xl sm:rounded-2xl p-5 w-full sm:max-w-md max-h-[85vh] flex flex-col gap-3"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2">
          <p className="text-sm font-semibold text-fg flex-1">Add a listing</p>
          <button
            onClick={onClose}
            className="min-h-11 min-w-11 -mr-1 inline-flex items-center justify-center text-muted hover:text-fg"
            aria-label="Close"
          >
            <Icon name="close" size={20} />
          </button>
        </div>

        {error && (
          <p className="text-xs text-bad bg-bad-tint border border-bad-line rounded-lg px-3 py-2">
            {error}
          </p>
        )}

        {!byHand && (
          <>
            <div className="flex gap-2">
              <input
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                placeholder="Search your products"
                aria-label="Search your products"
                className="min-w-0 flex-1 bg-sunken border border-line rounded-lg px-3 py-2.5 text-sm text-fg outline-none focus:border-accent"
              />
              {/* Brien, 9 Dec: the phone's long-press Paste did not work here. */}
              <PasteButton
                label="Paste into search"
                onPaste={(text) => {
                  setError('')
                  // A copied product link searches by its listing ID.
                  setFilter(/^\s*https?:\/\//i.test(text) ? listingIdFrom(text) : text.trim())
                }}
                onError={setError}
              />
            </div>

            <div className="overflow-y-auto -mx-1 px-1 flex-1 min-h-0">
              {loading ? (
                <p className="text-sm text-faint py-8 text-center">Loading products…</p>
              ) : shown.length === 0 ? (
                <p className="text-sm text-faint py-8 text-center">
                  {products.length === 0 ? 'No live products on this shop.' : 'Nothing matches.'}
                </p>
              ) : (
                <ul className="space-y-2">
                  {shown.map((p) => (
                    <li key={p.listing_id}>
                      <button
                        onClick={() => add(p.listing_id, p.product_name)}
                        disabled={Boolean(busyId)}
                        className="w-full flex items-center gap-3 text-left bg-raised border border-line2 rounded-xl p-2.5 hover:border-accent/50 disabled:opacity-50 transition-colors"
                      >
                        {p.image ? (
                          <img
                            src={p.image}
                            alt=""
                            className="w-11 h-11 rounded-lg object-cover shrink-0"
                          />
                        ) : (
                          <span className="w-11 h-11 rounded-lg bg-sunken shrink-0" />
                        )}
                        <span className="min-w-0 flex-1">
                          <span className="block text-sm text-fg truncate">
                            {p.product_name || p.listing_id}
                          </span>
                          {/* A product caps out (the shop's max_skus: 150 tried,
                              or learned), so how full it already is decides
                              whether this stream can use it at all. */}
                          <span className="block text-xs text-faint">
                            {p.sku_count} variation{p.sku_count === 1 ? '' : 's'}
                            {p.sku_count >= (p.max_skus ?? MAX_SKUS_PROVEN) && ' — full'}
                          </span>
                        </span>
                        {busyId === p.listing_id && (
                          <span className="text-xs text-muted shrink-0">Adding…</span>
                        )}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </>
        )}

        {byHand && (
          <div className="space-y-2">
            <label htmlFor="listing-id" className="text-xs text-muted">
              TikTok listing ID
            </label>
            <div className="flex gap-2">
              <input
                id="listing-id"
                autoFocus
                inputMode="numeric"
                value={listingId}
                onChange={(e) => {
                  setListingId(e.target.value)
                  setError('')
                }}
                onKeyDown={(e) => e.key === 'Enter' && submitTyped()}
                placeholder="e.g. 1734906684322056174"
                className="min-w-0 flex-1 bg-sunken border border-line rounded-lg px-3 py-2.5 text-sm text-fg font-mono outline-none focus:border-accent"
              />
              <PasteButton
                label="Paste a listing ID"
                onPaste={(text) => {
                  setError('')
                  // A copied product link or Seller Center page gives its number.
                  setListingId(listingIdFrom(text))
                }}
                onError={setError}
              />
            </div>
            <button
              onClick={submitTyped}
              disabled={Boolean(busyId)}
              className="w-full text-xs px-4 py-2.5 bg-accent hover:bg-accent-hover disabled:opacity-50 text-fg rounded-lg transition-colors"
            >
              {busyId ? 'Adding…' : 'Add'}
            </button>
          </div>
        )}

        <button
          onClick={() => {
            setByHand((v) => !v)
            setError('')
          }}
          className="text-xs text-faint hover:text-fg2 self-start"
        >
          {byHand ? '← Pick from my products' : 'Or paste a listing ID'}
        </button>
      </div>
    </div>
  )
}
