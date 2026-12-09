import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import {
  api,
  ApiError,
  HEAVY_READ,
  POLL_READ,
  type ListingState,
  type LiveVariant,
  type ReadPlan,
} from '../lib/api'
import {
  allDrafts,
  continuationTarget,
  getThumb,
  MAX_AUTO_ATTEMPTS,
  isStuck,
  PARKED,
  needsAttention,
  removeDraft,
  retryDraft,
  updateDraft,
} from '../offline/queue'
import type { QueuedDraft } from '../offline/queue'
import { useOnlineStatus } from '../hooks/useOnlineStatus'
import { useAutoRefresh } from '../hooks/useAutoRefresh'
import { LISTING_FULL_MARKER } from '../offline/push'
import { kickQueue, retryNow } from '../offline/runner'
import { onUploadStatus, uploadStatus, type UploadStatus } from '../offline/reach'
import {
  draftsTakenOver,
  driftedDrafts,
  landed,
  listingTotals,
  mergeRows,
  nameWithoutIdentifier,
  showsOriginalTotal,
  soldOut,
  splitRows,
} from './reconcile'
import {
  COST_SYMBOL,
  MAX_SKUS_PROVEN,
  costCurrencyOf,
  validateCost,
  validatePrice,
  type CostCurrency,
} from '../lib/tiktok-rules'
import CostField, {
  MixedCurrencyNote,
  markCostCurrencyChosen,
  otherCostCurrencies,
  rememberedCostCurrency,
  usableCostCurrency,
  useCurrencyQuestion,
} from './CostField'
import Icon from '../ui/Icon'
import { useDismiss } from '../ui/useDismiss'
import PhotoViewer from '../ui/PhotoViewer'
import { CheckedAge } from '../ui/CheckedAge'
import { publishTopRefresh } from '../lib/top-refresh'
import { useSkin } from '../lib/skin'

/** Between reads while something on the listing has not settled. */
const POLL_SETTLING_MS = 20_000
/** Between reads once everything on it has. */
const POLL_SETTLED_MS = 30_000
/** Coming back to the screen reads at once if the figures are older than this. */
const STALE_ON_RETURN_MS = 10_000
/** After a push lands, wait this long so a run of them costs one read. */
const PUSH_SETTLE_MS = 3_000

/**
 * The draft queue: what has been built, what has landed, and what has not.
 *
 * The queue pushes itself. There is no "upload now" button to forget, because
 * the failure mode being designed out is a stream's worth of SKUs sitting
 * unnoticed on someone's phone.
 */
export default function DraftQueue({
  drafts,
  listingId,
  onChanged,
  onLive,
  onDelete,
}: {
  drafts: QueuedDraft[]
  /** The listing these SKUs belong to, so its live state can be read back. */
  listingId: string | null
  onChanged: () => Promise<void>
  /**
   * Hand the listing's state upward.
   *
   * The review state and the real variation count belong in the listing bar
   * at the top of the screen, not in a banner inside this list — it is the
   * same fact, and stated here it was 400 px below the number it explains.
   */
  onLive?: (state: ListingState | null) => void
  onDelete: (draftId: string) => void | Promise<void>
}) {
  // Studio: on an iPad the list runs the full height beside the form instead
  // of a 320 px box with the bottom of the screen empty (review, 29 Nov).
  const studio = useSkin() === 'studio'
  const studioTall = studio ? ' md:max-h-[calc(100dvh-12rem)]' : ''
  const online = useOnlineStatus()
  // Shown from the data, not from a flag a re-render can strand: a row is
  // uploading exactly when the sender has marked it so.
  const working = drafts.some((d) => d.status === 'uploading')

  /**
   * What TikTok says about this listing, as of the last refresh.
   *
   * Null until asked. A push landing means TikTok ACCEPTED the SKU, which is
   * not the same as the variation being buyable — every edit sends the whole
   * product back for review — so "pushed" on this device must not be drawn as
   * "Live". Only this can say that.
   */
  const [live, setLive] = useState<ListingState | null>(null)
  const [checking, setChecking] = useState(false)
  const [checkError, setCheckError] = useState('')

  /** The variation someone has asked to remove, awaiting their confirmation. */
  const [removing, setRemoving] = useState<LiveVariant | null>(null)
  const [removeBusy, setRemoveBusy] = useState(false)
  /** Stays until dismissed: a confirmation that fades is one nobody sees. */
  const [removedNote, setRemovedNote] = useState('')
  /** The variation whose stock is being changed, if any. */
  const [adjusting, setAdjusting] = useState<LiveVariant | null>(null)

  /**
   * Did the last check give up rather than answer?
   *
   * A timeout is not the same as a failure — the figures on screen are simply
   * older than they look. Saying so, with the time they are from, is what
   * replaced two minutes of a frozen "Checking…".
   */
  const stale = checkError !== '' && live !== null

  async function confirmRemove() {
    if (!removing || !listingId) return
    setRemoveBusy(true)
    setCheckError('')
    try {
      const r = await api.removeVariation(listingId, removing.tiktok_sku_id)
      setRemovedNote(
        `${r.removed} removed from TikTok. ${r.variations_now} variation${r.variations_now === 1 ? '' : 's'} remain. ` +
          'The listing goes through review again; the others stay buyable meanwhile.',
      )
      setRemoving(null)
      await refresh()
      await onChanged()
    } catch (e: unknown) {
      setCheckError(e instanceof ApiError ? e.display : String(e))
      setRemoving(null)
    } finally {
      setRemoveBusy(false)
    }
  }

  /**
   * Which read is on screen, by the order the reads were asked for.
   *
   * Reads overlap — the timer's, a tap, the one after a removal — and they do
   * not answer in the order they were sent. An answer asked for before the one
   * on screen describes the listing as it was earlier: a read sent just before
   * a removal, answering after the removal's own read, would put the removed
   * variation back on the list. So it is dropped.
   */
  const readsAsked = useRef(0)
  const readShown = useRef(0)
  /** Reads still out. The timer does not start another while any is. */
  const reading = useRef(0)
  /** A push landed while a read was out, and that read may predate it. */
  const readAgain = useRef(false)
  /** When the answer on screen arrived, on this phone's clock. */
  const lastGood = useRef(0)
  const [readAt, setReadAt] = useState(0)
  /** `live` as of now, for handlers created by an earlier render. */
  const liveNow = useRef<ListingState | null>(null)
  /**
   * Nothing is drawn, handed up or reconciled after the screen has gone. A
   * read can take forty seconds, and the listing can be closed in one.
   */
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  function show(state: ListingState) {
    liveNow.current = state
    setLive(state)
    onLive?.(state)
  }

  /**
   * Read the listing. HEAVY_READ when somebody asked; the timer passes
   * POLL_READ. Resolves to what was shown, or null if nothing was.
   */
  /** A refresh tapped by a person, still out. */
  const [tapped, setTapped] = useState(false)

  async function refresh(plan: ReadPlan = HEAVY_READ): Promise<ListingState | null> {
    if (!listingId) return null
    const n = ++readsAsked.current
    reading.current++
    setChecking(true)
    // Before the request leaves: see readBegan in reconcile.ts.
    const asked_at = new Date().toISOString()
    try {
      const state = { ...(await api.listingState(listingId, plan)), asked_at }
      if (!alive.current || n < readShown.current) return null
      readShown.current = n
      lastGood.current = Date.now()
      setReadAt(lastGood.current)
      // Cleared on an answer rather than when asking, so a background read
      // does not blank "no reply" for the forty seconds it may take.
      setCheckError('')
      show(state)
      await reconcile(state)
      return state
    } catch (e: unknown) {
      // An older read failing says nothing about the newer answer on screen.
      if (alive.current && n >= readShown.current) setCheckError(e instanceof ApiError ? e.display : String(e))
      return null
    } finally {
      reading.current--
      if (alive.current) {
        setChecking(reading.current > 0)
        if (reading.current === 0 && readAgain.current) {
          readAgain.current = false
          void refresh(POLL_READ)
        }
      }
    }
  }

  /**
   * A stock change, on screen as soon as the backend has answered.
   *
   * `after` is TikTok's own figure, read back by the backend after the write,
   * so it is as good as a fresh read for this one variation. Waiting for the
   * whole listing to be read again left the old number on the row for as long
   * as that read took, and on a failed read, until the next one.
   *
   * It counts as an answer for the ordering above: a read asked for before
   * the change landed would put the old number back.
   */
  function showStock(v: LiveVariant, after: number) {
    const was = liveNow.current
    if (!was) return
    readShown.current = ++readsAsked.current
    show(withStock(was, v, after))
  }

  /** The same for a price: TikTok's figure on the row now, before the next read. */
  function showPrice(v: LiveVariant, price: string) {
    const was = liveNow.current
    if (!was) return
    readShown.current = ++readsAsked.current
    show({ ...was, variants: was.variants.map((x) => (sameVariant(x, v) ? { ...x, price } : x)) })
  }

  /** The same for a cost: what the backend now has on record, before the next read. */
  function showCost(v: LiveVariant, cost: string, currency: string) {
    const was = liveNow.current
    if (!was) return
    readShown.current = ++readsAsked.current
    show({
      ...was,
      variants: was.variants.map((x) => (sameVariant(x, v) ? { ...x, cost, cost_currency: currency } : x)),
    })
  }

  /**
   * The stock change may or may not have landed: look, never send it again.
   *
   * `setStock` is a delta. Repeating one that did land adds it twice, so the
   * person is shown what TikTok holds now — in the sheet they are about to
   * tap again — before they decide whether to.
   */
  async function checkStock(v: LiveVariant): Promise<LiveVariant | null> {
    const state = await refresh()
    const now = state?.variants.find((x) => sameVariant(x, v))
    if (now) setAdjusting((open) => (open && sameVariant(now, open) ? now : open))
    return now ?? null
  }

  /**
   * Correct this device's drafts against what the backend recorded.
   *
   * A push whose reply was lost sits here as "failed" while the backend has
   * the row as pushed and TikTok has the variation (B9, 7 Sep). Every fetch
   * of live state is a chance to notice, so every fetch does. The backend is
   * the only party that knows whether a write happened; the phone's opinion
   * of its own failed request is not evidence.
   */
  async function reconcile(state: ListingState) {
    // Read now, not from this render: the check when a listing opens runs
    // before the screen has loaded its drafts, so the closure's `drafts` was
    // empty, nothing was ever corrected and pushed drafts — full-size photos
    // and all — piled up on the phone until somebody tapped refresh.
    const mine = await allDrafts().then((all) => all.filter((d) => d.listing_id === listingId))
    const drifted = driftedDrafts(mine, state)
    for (const d of drifted) {
      await updateDraft(d.draft_id, {
        status: 'pushed',
        error: null,
        settled: true,
        // When we LEARNED it was pushed. The backend recorded it earlier, but
        // this read is the first moment this phone could know, and it is the
        // honest lower bound: a row present in this read cannot be judged
        // absent from it.
        pushed_at: state.checked_at,
        listing_id: d.listing_id ?? state.listing_id,
      })
    }

    /**
     * Hand the record over to the backend and stop keeping a copy.
     *
     * This is what makes two phones agree. See draftsTakenOver: a draft the
     * backend has spoken about is described in two places, and two places can
     * disagree — which is exactly what Brien and Wen Xuan were looking at.
     *
     * Deliberately after the drift pass, so a draft corrected to `pushed` a
     * moment ago is considered on the SAME read rather than lingering until
     * the next one.
     */
    const takenOver = draftsTakenOver(
      drifted.length ? await allDrafts().then((all) => all.filter((d) => d.listing_id === listingId)) : mine,
      state,
    )
    for (const d of takenOver) await removeDraft(d.draft_id)

    if (drifted.length || takenOver.length) await onChanged()
  }

  // Read when the listing opens, whenever there is one: a second phone with no
  // drafts of its own still has to see what the first phone and Seller Center
  // have put on it.
  useEffect(() => {
    if (listingId) void refresh()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listingId])

  /**
   * Read again when a push lands.
   *
   * This was meant to happen already, through an effect keyed on the number
   * of pushed drafts. It returned early once anything had been read, so after
   * the first answer a landed push changed nothing on screen until somebody
   * tapped refresh.
   *
   * "Lands" is a draft this screen saw unpushed that is now pushed. A draft
   * that arrives already pushed is one the opening read is about to cover, not
   * a push. A few seconds' wait lets a run of pushes share one read, and a
   * push landing while a read is out is remembered rather than dropped: that
   * read was asked for before it.
   */
  const statusBefore = useRef(new Map<string, QueuedDraft['status']>())
  const pushRead = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => {
    const before = statusBefore.current
    const pushedNow = drafts.some(
      (d) => d.status === 'pushed' && before.has(d.draft_id) && before.get(d.draft_id) !== 'pushed',
    )
    statusBefore.current = new Map(drafts.map((d) => [d.draft_id, d.status]))
    if (!listingId || !pushedNow || pushRead.current) return
    pushRead.current = setTimeout(() => {
      pushRead.current = null
      if (!alive.current) return
      if (reading.current > 0) readAgain.current = true
      else void refresh(POLL_READ)
    }, PUSH_SETTLE_MS)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drafts, listingId])
  useEffect(
    () => () => {
      if (pushRead.current) clearTimeout(pushRead.current)
    },
    [],
  )

  /**
   * The list as shown: this phone's drafts plus every variation the backend
   * or TikTok has that this phone did not make, in creation order. See
   * mergeRows for why — two phones on one stream saw two different lists.
   */
  const rows = useMemo(() => mergeRows(drafts, live), [drafts, live])

  /**
   * On the listing, versus taken off it.
   *
   * Removed variations were sitting in the main list, so a listing with five
   * deletions made you scroll past five dead rows to reach the live ones. They
   * keep their own tab rather than disappearing: a removal is a decision
   * somebody made, and the record of it is worth being able to find.
   */
  const { active, removed } = useMemo(() => splitRows(rows, live), [rows, live])
  // 'soldout' is Studio's third tab; Classic never sets it.
  const [tab, setTab] = useState<'active' | 'soldout' | 'removed'>('active')

  /**
   * The removed list, fetched when its tab is opened and not before.
   *
   * It used to arrive with every refresh. On Brien's 15 Sep stream that was
   * 116 rows against 12 live — ninety per cent of the payload, over 4G, then
   * sorted and rendered by the phone, on the screen that refreshes most. The
   * record is worth keeping; paying for it every few seconds is not.
   */
  const [removedRows, setRemovedRows] = useState<LiveVariant[] | null>(null)
  /** How many removals exist altogether, so the screen can say what it is not showing. */
  const [removedTotal, setRemovedTotal] = useState(0)
  const [removedBusy, setRemovedBusy] = useState(false)
  const [removedError, setRemovedError] = useState('')
  /** The variation being put back, and how many to put back with it. */
  const [restoring, setRestoring] = useState<LiveVariant | null>(null)
  const removedCount = live?.removed_count ?? removed.length

  /**
   * Read the listing again by itself while somebody is looking at it.
   *
   * It was read once on opening and then only when somebody tapped refresh
   * or this phone changed something, on the reasoning that review takes
   * minutes and a timer through a three-hour broadcast spends the shop's rate
   * limit on nothing. So a second phone did not see the first phone's SKUs
   * arrive, and a Reviewing badge stayed after TikTok had passed it, until
   * somebody thought to tap.
   *
   * What keeps the cost down instead: only while the page is visible and
   * online; one read at a time, started after the last one settles; the light
   * plan, so a slow tick is never hedged into two; and not while a sheet or
   * the remove dialog is open, so the list does not change under a thumb.
   * Twenty seconds while something is still settling, thirty once nothing is.
   * Each read is two TikTok product reads and a Sheet read — at twenty
   * seconds a three-hour stream is at most about 1,100 URL fetches per phone,
   * against Apps Script's 20,000 a day (LIMITS.md).
   */
  const settling =
    drafts.some((d) => d.status === 'pushed' && !landed(live, d.identifier, d.idempotency_key)) ||
    (live?.variants ?? []).some(
      (v) => v.state === 'reviewing' || v.state === 'pending' || v.state === 'not_listed',
    )
  const pollMs = settling ? POLL_SETTLING_MS : POLL_SETTLED_MS
  useAutoRefresh({
    enabled: Boolean(listingId),
    everyMs: pollMs,
    staleAfterMs: STALE_ON_RETURN_MS,
    lastGoodAt: () => lastGood.current,
    busy: () => reading.current > 0 || adjusting !== null || removing !== null || restoring !== null,
    read: () => refresh(POLL_READ),
  })

  const loadRemoved = useCallback(async () => {
    if (!listingId) return
    setRemovedBusy(true)
    setRemovedError('')
    try {
      const r = await api.removedVariations(listingId)
      setRemovedRows(r.variants)
      setRemovedTotal(r.total ?? r.variants.length)
    } catch (e: unknown) {
      setRemovedError(e instanceof ApiError ? e.display : String(e))
    } finally {
      setRemovedBusy(false)
    }
  }, [listingId])

  // Opening the tab is the trigger, and only the first time: it is a record,
  // so it does not change while somebody is looking at it.
  useEffect(() => {
    if (tab === 'removed' && removedRows === null && !removedBusy) void loadRemoved()
  }, [tab, removedRows, removedBusy, loadRemoved])

  // The tab only exists while there is something in it, and the moment it
  // empties the view goes back rather than showing an empty pane.
  useEffect(() => {
    if (removedCount === 0 && tab === 'removed') setTab('active')
  }, [removedCount, tab])

  /**
   * Studio's Sold out tab: a filter of the variations still on the listing,
   * not a separate place (design canvas, 29 Nov). A sold-out variation stays
   * under On listing too, marked Sold out, because restocking it is the thing
   * most often wanted next and it should not vanish from the main list.
   */
  const soldOutRows = useMemo(
    () =>
      active.filter((row) => {
        const v = row.kind === 'draft' ? liveFor(live, row.draft.identifier, row.draft.idempotency_key) : row.live
        return v ? soldOut(v) : false
      }),
    [active, live],
  )

  const shown = tab === 'removed' ? [] : tab === 'soldout' ? soldOutRows : active

  /** When TikTok was last asked, in Singapore time. Empty until it has been. */
  const checkedAt = live
    ? new Date(live.checked_at).toLocaleTimeString('en-SG', {
        hour: '2-digit',
        minute: '2-digit',
        timeZone: 'Asia/Singapore',
      })
    : ''

  /**
   * The same "updated … ago" and refresh, mirrored into the sticky top bar so a refresh is one
   * tap away wherever the list is scrolled (Brien, 4 Dec 2026). Same read, same rules: off only
   * while this tap's own read is out.
   */
  const tapRefresh = useRef<() => void>(() => {})
  tapRefresh.current = () => {
    setTapped(true)
    void refresh().finally(() => {
      if (alive.current) setTapped(false)
    })
  }
  useEffect(() => {
    publishTopRefresh(
      listingId
        ? {
            at: readAt,
            warnAfterMs: 2 * pollMs,
            checking,
            busy: tapped,
            stale,
            title: `TikTok last checked at ${checkedAt}`,
            refresh: () => tapRefresh.current(),
          }
        : null,
    )
  }, [listingId, readAt, pollMs, checking, tapped, stale, checkedAt])
  useEffect(() => () => publishTopRefresh(null), [])

  /**
   * Nudge the app's sender whenever this listing's queue changes.
   *
   * The sender used to live HERE, as an effect guarded by a `working` flag, and
   * saving the next SKU mid-push tore the effect down with the flag stuck on —
   * the queue then sat at "queued, N waiting" until the listing was reopened
   * (Brien, 17 Oct; BRI21–28 reached the backend nineteen hours late). It is
   * now one loop for the whole app, in offline/runner.ts, that no screen can
   * stop. This only tells it to look now rather than at its next heartbeat.
   */
  useEffect(() => {
    if (online) kickQueue()
  }, [online, drafts])

  /**
   * SKUs moving to this listing's continuation, before it exists (29 Nov
   * audit).
   *
   * The screen lists drafts by listing id, and these have none until the
   * continuation's first push creates it. So a continuation whose create was
   * refused stranded them: the header said "30 need you", no listing showed
   * a row, and there was no Retry anywhere. They show here, under the
   * listing they continue, until they have a listing of their own. Re-read
   * whenever this listing's drafts change, which the screen does on every
   * push the sender makes.
   */
  const [moving, setMoving] = useState<QueuedDraft[]>([])
  useEffect(() => {
    if (!listingId) {
      setMoving([])
      return
    }
    let cancelled = false
    allDrafts()
      .then((all) => {
        if (cancelled) return
        setMoving(all.filter((d) => d.continues_from === listingId && d.listing_id === null && !d.settled && d.status !== 'pushed'))
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [listingId, drafts])

  const allStuck = needsAttention(drafts)
  // Parked because the listing filled up, rather than because the SKU is bad.
  const full = allStuck.filter((d) => d.error?.includes(LISTING_FULL_MARKER))
  const stuck = allStuck.filter((d) => !d.error?.includes(LISTING_FULL_MARKER))
  // The cap the backend said it filled at ("full at N variations": 150 tried,
  // or the figure TikTok taught it), so the banner never claims a number the
  // listing did not stop at.
  const fullAt = (() => {
    for (const d of full) {
      const m = /full at (\d+) variations/.exec(d.error ?? '')
      if (m) return Number(m[1])
    }
    // Older wording carries no "full at N": the documented figure, never the
    // 150 this app only tries.
    return MAX_SKUS_PROVEN
  })()

  /**
   * Move every SKU waiting on the full listing into one new continuation
   * listing.
   *
   * They share a new stream key so the first of them creates the listing and
   * the rest append to it — exactly as a fresh stream behaves, which is what
   * this is.
   */
  async function continueInNewListing() {
    // Join the continuation that already exists, if there is one (29 Nov
    // audit): each tap used to make another product with the same title.
    const target = listingId
      ? continuationTarget(await allDrafts(), listingId)
      : { stream_id: crypto.randomUUID(), listing_id: null }
    for (const draft of full) {
      await startContinuationListing(draft, target.stream_id, target.listing_id)
    }
    await onChanged()
  }

  if (drafts.length === 0 && moving.length === 0 && !(live && live.variants.length > 0)) {
    // A card rather than bare text, because on an iPad this is a whole column.
    // Floating grey words in an empty half-screen read as something failing to
    // load; a panel reads as a place where SKUs will appear.
    return (
      <div className="bg-raised border border-line2 border-dashed rounded-xl px-4 py-8 text-center">
        <p className="text-sm text-faint">No SKUs yet</p>
        <p className="text-xs text-ghost mt-1">
          They appear here as you add them, and upload themselves.
        </p>
      </div>
    )
  }

  const renderDraft = (draft: QueuedDraft) => {
    const v = liveFor(live, draft.identifier, draft.idempotency_key)
    const canAdjust = Boolean(v && v.on_tiktok && !v.removed && v.stock_available !== null)
    // The same predicate the banner counts with, so the two can never
    // disagree about whether this row is still trying.
    const stuckHere = isStuck(draft)
    const error = draft.error ? draft.error.replace(LISTING_FULL_MARKER, '').trim() : ''

    // Removing from TikTok takes something away from buyers, so it asks
    // first; discarding a draft that never got there does not. One or the
    // other, never both, and neither until there is something to act on.
    const onTikTok = Boolean(v?.on_tiktok && v.tiktok_sku_id && !v.removed)
    const remove =
      draft.status !== 'pushed'
        ? { fn: () => void onDelete(draft.draft_id), label: `Delete ${draft.identifier}` }
        : onTikTok && v
          ? { fn: () => setRemoving(v), label: `Remove ${draft.identifier} from TikTok` }
          : null

    return (
      <VariantRow
        key={draft.draft_id}
        identifier={draft.identifier}
        name={draft.title}
        photo={<Thumbnail draft={draft} fallback={v?.image_url ?? ''} />}
        // TikTok's price once the backend has one: a price changed after the
        // push — here, on another phone, or in Seller Center — is not this
        // draft's. `||` rather than `??`, so an empty figure is not shown as
        // no price at all.
        price={v?.price || draft.price}
        stock={
          v ? (
            <StockState v={v} />
          ) : (
            // "Queued" here sat beside a "Sent" badge on every SKU pushed since
            // the listing was last checked, and made a healthy queue read as a
            // stuck one. Before TikTok has been asked there is no stock to show.
            <span className="text-faint shrink-0">{draft.status === 'pushed' ? '—' : 'Queued'}</span>
          )
        }
        meta={v ? variantMeta(v) : ''}
        chips={v ? <MetaChips v={v} /> : null}
        badge={<StatusBadge draft={draft} live={v} />}
        // Studio's second line: what state it is in, then its cost. The
        // backend's word once it has one; until then, this phone's.
        status={
          <StatusLine
            state={draft.status === 'pushed' && v ? <StateWord v={v} /> : <StatusBadge draft={draft} live={v} />}
            cost={v ? costText(v) : draft.cost ? costLabel(draft.cost, draft.cost_currency) : null}
            who={v?.created_by ?? ''}
          />
        }
        stockChip={v ? <StockChip v={v} /> : null}
        {...(canAdjust && v ? { onOpen: () => setAdjusting(v) } : {})}
        {...(remove ? { onDelete: remove.fn, deleteLabel: remove.label } : {})}
      >
        {/* TikTok's own rejection text, verbatim. A generic "failed" is what
            makes an app impossible to recover from mid-broadcast. */}
        {error && <p className="text-[11px] text-bad">{error}</p>}
        {/* The backend shortened the name after it was typed (TikTok refused
            the longer one and it went at 50): said here, never silently. */}
        {draft.name_shortened_to && (
          <p className="text-[11px] text-warn break-words" data-testid="name-shortened">
            Buyers see: “{draft.name_shortened_to}” (shortened to {draft.name_shortened_to.length} characters)
          </p>
        )}
        {/* Only on a SKU that has stopped trying by itself. Offering it on one
            still counting down invites a second copy of something in flight. */}
        {stuckHere && (
          <button
            onClick={() => void retryDraft(draft.draft_id).then(onChanged)}
            className={`mt-1 ${studio ? 'text-xs px-3 min-h-11' : 'text-[11px] px-2.5 min-h-8'} inline-flex items-center gap-1 rounded-lg bg-accent hover:bg-accent-hover text-white`}
          >
            <Icon name="refresh" size={14} />
            Retry {draft.identifier}
          </button>
        )}
      </VariantRow>
    )
  }

  return (
    <div
      className={
        studio
          ? 'md:bg-raised md:border md:border-line2 md:rounded-[28px] md:overflow-hidden'
          : 'bg-raised border border-line2 rounded-xl overflow-hidden'
      }
    >
      {/*
        A 44 px header, not a card lid.

        "ON THIS LISTING" rather than "SKUs (9/10 sent)": the list is now
        everything on the listing — this phone's, other phones', Seller
        Center's — so a count of what THIS device sent is the wrong number to
        lead with. The refresh is an icon on the right, in the corner a right
        thumb reaches, and it says when it last looked rather than only whether
        it is looking now.
      */}
      {studio ? (
        /* Studio: the label alone on the left, as in the design canvas; the
           tabs move below the totals as a segmented control, where three of
           them fit at full size. */
        <div className="flex items-center gap-2 h-11 pl-1 md:pl-4 md:pr-1">
          <span className="font-mono text-xs tracking-[0.12em] text-muted uppercase whitespace-nowrap">
            On this listing
          </span>
          <span className="flex-1 min-w-1" />
          {working ? (
            <span className="text-xs text-info whitespace-nowrap">Uploading…</span>
          ) : !online ? (
            <span className="text-xs text-warn whitespace-nowrap">Waiting for signal</span>
          ) : stale ? (
            // A check that gave up. The last good time stays on screen, because
            // stale figures with a timestamp beat no figures at all.
            <span className="text-xs text-warn whitespace-nowrap">
              no reply · showing {checkedAt}
            </span>
          ) : (
            readAt > 0 && (
              <CheckedAge
                at={readAt}
                warnAfterMs={2 * pollMs}
                short={false}
                word="updated"
                title={`TikTok last checked at ${checkedAt}`}
              />
            )
          )}
          {listingId && (
            <button
              // Off only while this tap's own read is out. It was off for any
              // read, so a tap during a slow background read did nothing for
              // up to forty seconds; the newest answer wins either way.
              onClick={() => {
                setTapped(true)
                void refresh().finally(() => {
                  if (alive.current) setTapped(false)
                })
              }}
              disabled={tapped}
              className={`min-h-11 min-w-11 inline-flex items-center justify-center rounded-lg disabled:opacity-50 ${
                stale ? 'text-warn' : 'text-fg2'
              }`}
              aria-label="Check TikTok for this listing"
              title="Check TikTok for this listing"
            >
              <Icon name="refresh" size={20} className={checking ? 'animate-spin' : ''} />
            </button>
          )}
        </div>
      ) : (
        <div className="flex items-center gap-2 h-11 pl-3 pr-1 border-b border-line2">
          {removedCount === 0 ? (
            <>
              <span className="text-xs font-semibold tracking-wide text-muted uppercase whitespace-nowrap">
                On this listing
              </span>
              <span className="text-xs text-faint">{active.length}</span>
            </>
          ) : (
            /* Two tabs, and only once there is a second one to show. During a
               clean stream the header reads exactly as before.

               `min-w-0` on the group and `shrink` on the buttons is not
               decoration: without it the two tabs, the freshness note and the
               refresh button together exceed 375px, and flex lets the text boxes
               collapse below their content so the words draw on top of each
               other. Truncating is the honest failure. */
            <div className="flex items-center gap-0.5 min-w-0">
              <QueueTab
                label="On listing"
                count={active.length}
                on={tab === 'active'}
                onClick={() => setTab('active')}
              />
              <QueueTab
                label="Removed"
                count={removedCount}
                on={tab === 'removed'}
                onClick={() => setTab('removed')}
              />
            </div>
          )}
          <span className="flex-1 min-w-1" />
          {working ? (
            <span className="text-xs text-info whitespace-nowrap">Uploading…</span>
          ) : !online ? (
            <span className="text-xs text-warn whitespace-nowrap">Waiting for signal</span>
          ) : stale ? (
            // A check that gave up. The last good time stays on screen, because
            // stale figures with a timestamp beat no figures at all.
            <span className="text-xs text-warn whitespace-nowrap">
              no reply · showing {checkedAt}
            </span>
          ) : (
            readAt > 0 && (
              <CheckedAge
                at={readAt}
                warnAfterMs={2 * pollMs}
                short={removedCount !== 0}
                title={`TikTok last checked at ${checkedAt}`}
              />
            )
          )}
          {listingId && (
            <button
              // Off only while this tap's own read is out. It was off for any
              // read, so a tap during a slow background read did nothing for
              // up to forty seconds; the newest answer wins either way.
              onClick={() => {
                setTapped(true)
                void refresh().finally(() => {
                  if (alive.current) setTapped(false)
                })
              }}
              disabled={tapped}
              className={`min-h-11 min-w-11 inline-flex items-center justify-center rounded-lg disabled:opacity-50 ${
                stale ? 'text-warn' : 'text-fg2'
              }`}
              aria-label="Check TikTok for this listing"
              title="Check TikTok for this listing"
            >
              <Icon name="refresh" size={20} className={checking ? 'animate-spin' : ''} />
            </button>
          )}
        </div>
      )}

      {(studio ? tab !== 'removed' : tab === 'active') && live && (
        <ListingTotals variants={live.variants} removed={live.removed_totals} />
      )}

      {studio && (
        <div className="pt-1 md:px-3 space-y-2">
          {/* On listing / Sold out / Removed. Pressed state rather than ARIA
              tabs, as the Classic tabs: each is a filter of one list. Removed
              only appears once something has been, as in Classic. */}
          <div role="group" aria-label="Variations" className="flex gap-1.5 p-1 rounded-[16px] bg-raised md:bg-sunken border border-line2">
            <SegmentTab label="On listing" count={active.length} on={tab === 'active'} onClick={() => setTab('active')} />
            <SegmentTab label="Sold out" count={soldOutRows.length} on={tab === 'soldout'} onClick={() => setTab('soldout')} />
            {removedCount > 0 && (
              <SegmentTab label="Removed" count={removedCount} on={tab === 'removed'} onClick={() => setTab('removed')} />
            )}
          </div>
          <p className="text-xs text-faint px-1">
            Sold-out variations stay here too, marked Sold out. The Sold out tab is a shortcut to just those.
          </p>
        </div>
      )}

      <div className={studio ? 'pt-3 space-y-2.5 md:p-3' : 'p-3 space-y-2.5'}>

      <BurstProgress drafts={drafts} />

      {removedNote && (
        <div className="flex items-start gap-2 text-xs text-ok bg-ok-tint border border-ok-line rounded-lg px-3 py-2.5">
          <p className="flex-1">{removedNote}</p>
          <button
            onClick={() => setRemovedNote('')}
            className="text-ok/70 hover:text-fg min-h-6 px-1"
            aria-label="Dismiss"
          >
            <Icon name="close" size={16} />
          </button>
        </div>
      )}

      {checkError && (
        <p className="text-xs text-bad bg-bad-tint border border-bad-line rounded-lg px-3 py-2">
          {checkError}
        </p>
      )}

      {/* A full listing is not a fault — a product caps out (150 tried, 100
          documented, or what TikTok refused above), so a long factory run
          simply outgrows one. It gets its own
          banner and its own action, well away from the failure banner, so
          nobody reads "could not be listed" and assumes something broke. */}
      {full.length > 0 && (
        <div className="text-xs bg-warn-tint border border-warn-line rounded-lg px-3 py-2.5 space-y-2">
          <p className="text-warn">
            This listing is full at {fullAt} variations. {full.length} SKU{full.length === 1 ? '' : 's'}{' '}
            waiting.
          </p>
          <button
            onClick={() => void continueInNewListing()}
            className="min-h-11 w-full rounded-lg bg-warn-solid px-3 font-medium text-on-warn active:scale-[0.99] transition-transform"
          >
            Start continuation listing
          </button>
          <p className="text-warn/60">
            Creates a second listing for the same factory run. Your SKU numbering carries on.
          </p>
        </div>
      )}

      {stuck.length > 0 && (
        <p className="text-xs text-bad bg-bad-tint border border-bad-line rounded-lg px-3 py-2">
          {stuck.length} SKU{stuck.length === 1 ? '' : 's'} could not be listed and stopped
          retrying. Fix the problem shown, then retry.
        </p>
      )}

      {moving.length > 0 && tab !== 'removed' && (
        <div className="space-y-1.5">
          <p className="text-xs text-warn">
            {moving.length} SKU{moving.length === 1 ? '' : 's'} moving to the continuation listing. The
            first creates it; they show under it once it exists.
          </p>
          <ul className="space-y-1">{moving.map(renderDraft)}</ul>
        </div>
      )}

      {restoring && (
        <RestoreSheet
          v={restoring}
          onClose={() => setRestoring(null)}
          onDone={async (note) => {
            setRestoring(null)
            setRemovedNote(note)
            setRemovedRows(null)
            await refresh()
            await onChanged()
          }}
          listingId={listingId}
        />
      )}

      {tab === 'removed' && (
        <ul className={studio ? 'space-y-2 md:max-h-[calc(100dvh-26rem)] md:overflow-y-auto' : `space-y-1 max-h-80 overflow-y-auto${studioTall}`}>
          {removedBusy && <li className="text-xs text-faint py-4 text-center">Loading…</li>}
          {removedError && <li className="text-xs text-bad py-4 text-center">{removedError}</li>}
          {(removedRows ?? []).map((v) => (
            <RemoteRow
              key={`removed:${v.tiktok_sku_id || v.identifier}`}
              v={v}
              onRemove={() => {}}
              onAdjust={() => {}}
              {...(v.restorable ? { onRestore: () => setRestoring(v) } : {})}
            />
          ))}
          {removedRows !== null && removedRows.length === 0 && !removedBusy && (
            <li className="text-xs text-faint py-4 text-center">Nothing has been removed.</li>
          )}
          {/* Says what it is NOT showing, rather than letting a short list read
              as the whole history. The rest are in the Sheet, where they can be
              filtered properly — which a phone list never could. */}
          {removedRows !== null && removedTotal > removedRows.length && (
            <li className="text-[11px] text-ghost py-3 text-center">
              The {removedRows.length} most recent of {removedTotal}. The rest are in the data
              sheet.
            </li>
          )}
        </ul>
      )}

      {/* Studio: no inner scroller on a phone, where the page already
          scrolls and a box inside it made two scrolls fight; on an iPad the
          list scrolls beside the form. */}
      <ul
        className={`${
          studio ? 'space-y-2 md:max-h-[calc(100dvh-26rem)] md:overflow-y-auto' : `space-y-1 max-h-80 overflow-y-auto${studioTall}`
        }${tab === 'removed' ? ' hidden' : ''}`}
      >
        {shown.map((row) =>
          row.kind === 'draft' ? (
            renderDraft(row.draft)
          ) : (
            <RemoteRow
              key={row.key}
              v={row.live}
              onRemove={setRemoving}
              onAdjust={setAdjusting}
            />
          ),
        )}
      </ul>
      {tab === 'active' && active.length === 0 && removed.length > 0 && (
        <p className="text-xs text-faint py-4 text-center">
          Every variation on this listing has been removed.
        </p>
      )}
      {tab === 'soldout' && soldOutRows.length === 0 && (
        <p className="text-xs text-faint py-4 text-center">Nothing on this listing is sold out.</p>
      )}
      {studio && tab !== 'removed' && shown.length > 0 && (
        <p className="text-xs text-faint text-center pt-1 pb-1">
          Tap a variation for stock, price and cost · newest first
        </p>
      )}
      </div>

      {adjusting && (
        <StockSheet
          v={adjusting}
          listingId={listingId}
          costCurrenciesHere={otherCostCurrencies(
            (live?.variants ?? []).filter((x) => !x.removed && !sameVariant(x, adjusting)),
          )}
          onClose={() => setAdjusting(null)}
          onDone={async (note, changed) => {
            setRemovedNote(note)
            setAdjusting(null)
            if (changed?.stock_available !== undefined) showStock(adjusting, changed.stock_available)
            if (changed?.price !== undefined) showPrice(adjusting, changed.price)
            if (changed?.cost !== undefined) showCost(adjusting, changed.cost, changed.cost_currency ?? '')
            // Still read: the rest of the row — sold, held, the badge — is the
            // backend's to say, and only a read brings it.
            await refresh(changed ? POLL_READ : HEAVY_READ)
          }}
          onUnknown={() => checkStock(adjusting)}
          onStale={() => void checkStock(adjusting)}
        />
      )}

      {removing && (
        <RemoveDialog
          variant={removing}
          busy={removeBusy}
          onCancel={() => setRemoving(null)}
          onConfirm={() => void confirmRemove()}
        />
      )}
    </div>
  )
}

/**
 * The one warning in the app that stands between a tap and a loss.
 *
 * Everything else here is additive or local. This deletes a variation buyers
 * can currently purchase, and a mis-tap on a phone in a factory is not rare —
 * so it names the variation, says what changes, and puts the destructive
 * button away from where the thumb already is.
 */
function RemoveDialog({
  variant,
  busy,
  onCancel,
  onConfirm,
}: {
  variant: LiveVariant
  busy: boolean
  onCancel: () => void
  onConfirm: () => void
}) {
  const label = variant.identifier || variant.variant
  // Escape backs out of a destructive confirmation, which is the one place a
  // way out matters most.
  useDismiss(busy ? () => {} : onCancel)
  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-scrim px-4 pb-6 sm:pb-0"
      onClick={busy ? undefined : onCancel}
    >
      <div
        className="w-full max-w-sm bg-surface border border-bad-line rounded-2xl p-5 space-y-3"
        role="alertdialog"
        aria-modal="true"
        onClick={(e) => e.stopPropagation()}
      >
        <p className="text-sm font-semibold text-fg">
          Remove <span className="font-mono text-identifier">{label}</span> from TikTok?
        </p>
        {variant.variant && variant.variant !== label && (
          <p className="text-xs text-muted -mt-1">{variant.variant}</p>
        )}
        <ul className="text-xs text-fg2 space-y-1.5 list-disc pl-4">
          <li>Buyers will no longer see or purchase this variation.</li>
          <li>Orders already placed for it are <span className="text-fg">not</span> affected.</li>
          <li>The listing goes through TikTok review again. The other variations stay buyable meanwhile.</li>
          <li className="text-warn">This cannot be undone from the app.</li>
        </ul>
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
            className="flex-1 min-h-11 rounded-lg bg-bad-solid hover:bg-bad-solid-hover disabled:opacity-50 text-sm text-fg font-medium"
          >
            {busy ? 'Removing…' : `Remove ${label}`}
          </button>
        </div>
      </div>
    </div>
  )
}

/**
 * A draft's photo, read from IndexedDB at render time.
 *
 * `image_preview` is a `blob:` URL, and a blob URL only exists for the life of
 * the document that made it — the browser revokes it on unload. Persisting one
 * in IndexedDB therefore stores a string that is guaranteed to be dead the
 * next time the app opens, which is exactly what it looked like: this
 * session's SKU showed its photo and every earlier one showed a broken image.
 *
 * The photo itself was never lost. It is in IndexedDB beside the draft, so the
 * fix is to make the URL here and revoke it on the way out, rather than to
 * keep one across sessions. `image_preview` is still honoured when it happens
 * to be from this session, which saves a read on the row just added.
 */
/**
 * One of the queue's two tabs.
 *
 * Sized as a real touch target rather than a text link: it sits in the header
 * strip a right thumb reaches for, next to the refresh button, and a 20px word
 * there gets missed at speed.
 */
function QueueTab({
  label,
  count,
  on,
  onClick,
}: {
  label: string
  count: number
  on: boolean
  onClick: () => void
}) {
  return (
    <button
      onClick={onClick}
      aria-pressed={on}
      className={`min-h-11 px-1.5 inline-flex items-center gap-1 rounded-lg text-[13px] font-semibold min-w-0 ${
        on ? 'text-fg' : 'text-faint'
      }`}
    >
      <span className="truncate">{label}</span>
      <span className={`font-normal shrink-0 ${on ? 'text-fg2' : 'text-ghost'}`}>{count}</span>
    </button>
  )
}

function Thumbnail({ draft, fallback }: { draft: QueuedDraft; fallback: string }) {
  const [url, setUrl] = useState<string | null>(null)
  const studio = useSkin() === 'studio'

  useEffect(() => {
    let revoke: string | null = null
    let cancelled = false

    void (async () => {
      // The small copy when there is one: a 48 px row decoding the 1600 px
      // upload is about 10 MB of bitmap a row (29 Nov audit).
      const blob = await getThumb(draft.draft_id).catch(() => undefined)
      if (cancelled || !blob) return
      revoke = URL.createObjectURL(blob)
      setUrl(revoke)
    })()

    return () => {
      cancelled = true
      // Not revoking leaks the blob for as long as the app is open, and a
      // three-hour stream is two hundred photos.
      if (revoke) URL.revokeObjectURL(revoke)
    }
  }, [draft.draft_id])

  // The local blob is the fast path and the one that works with no signal.
  // The fallback matters after a reinstall or a cache eviction, when the draft
  // row survives in the queue but its photo does not: without it a SKU this
  // phone listed itself would show an empty square.
  const src = url || fallback
  if (!src) return <div className={studio ? STUDIO_PHOTO + ' bg-chip' : 'w-12 h-12 rounded-lg bg-chip shrink-0'} />
  // Decoded off the main thread and only once scrolled near: a Bulk Add puts
  // sixty full photos in this list at once, and decoding them all up front
  // stalls the screen the operator is typing into.
  return (
    <img
      src={src}
      alt=""
      decoding="async"
      loading="lazy"
      className={studio ? `${STUDIO_PHOTO} object-cover` : 'w-12 h-12 rounded-lg object-cover shrink-0'}
    />
  )
}

/**
 * What the upload banner says right now.
 *
 * It said "Uploading 0 of 5 — keep this screen open" for twenty minutes on
 * 3 Dec while nothing moved, which told nobody whether to change wifi, wait,
 * or wake the iPad. It now says what the queue is doing, from the sender's
 * own state (reach.ts) and the drafts on screen:
 *
 *   sending        "Uploading A8 · waiting 35s"
 *   server slow    "Server is working on A8 (TikTok slow) · 50s"   (the probe got a reply)
 *   offline        "No connection to the server — …"               (the probe got none)
 *   backing off    "Retrying A8 in 15s", with Retry now
 *
 * "keep this screen open" only while something is actually being sent.
 */
export interface BannerText {
  main: string
  /** The progress line under it; null when there is no burst to count. */
  sub: string | null
  /** Offer "Retry now": something is waiting out a delay it need not. */
  retry: boolean
  /** Say once that iOS paused the app. */
  paused: boolean
  /** Something is wrong enough to show the banner for a single SKU. */
  trouble: boolean
}

export const OFFLINE_TEXT =
  "No connection to the server — your items are saved here and will send when it's back. Try other wifi."
export const PAUSED_TEXT = 'The iPad paused the app while it was hidden — sending again now.'

const secs = (ms: number) => Math.max(0, Math.round(ms / 1000))

export function bannerText(
  drafts: readonly QueuedDraft[],
  status: UploadStatus,
  now: number,
  progress: { sent: number; total: number } | null,
): BannerText {
  const mine = status.current && drafts.some((d) => d.draft_id === status.current!.draftId) ? status.current : null
  const waiting = drafts
    .filter((d) => !d.settled && d.status === 'failed' && !isStuck(d) && d.retryAfter > now && d.retryAfter !== PARKED)
    .sort((a, b) => a.retryAfter - b.retryAfter)
  // A verdict about a write in flight counts only if a probe made it during
  // that write: the last one's "offline" or "slow" is kept between writes,
  // and a retry that is going through must not open with "No connection".
  const fresh = (w: { startedAt: number } | null) => w !== null && status.probedAt !== null && status.probedAt >= w.startedAt
  const offline = status.reach === 'offline' && (mine ? fresh(mine) : waiting.length > 0)
  const slow = mine !== null && status.reach === 'server-slow' && fresh(mine)
  const count = progress ? `${progress.sent} of ${progress.total} sent` : null
  let main: string
  let sending = false
  if (offline) {
    main = OFFLINE_TEXT
  } else if (mine) {
    sending = true
    const s = secs(now - mine.startedAt)
    main =
      slow
        ? `Server is working on ${mine.identifier} (TikTok slow) · ${s}s`
        : s >= 5
          ? `Uploading ${mine.identifier} · waiting ${s}s`
          : `Uploading ${mine.identifier}`
  } else if (drafts.some((d) => !d.settled && d.status === 'uploading')) {
    // In flight from another tab, or before this one's sender has said so.
    sending = true
    main = `Uploading ${drafts.find((d) => !d.settled && d.status === 'uploading')!.identifier}`
  } else if (waiting.length) {
    main = `Retrying ${waiting[0]!.identifier} in ${Math.max(1, secs(waiting[0]!.retryAfter - now))}s`
  } else {
    main = 'Waiting to upload'
  }
  const sub = count ? (sending ? `${count} — keep this screen open` : count) : null
  return {
    main,
    sub,
    retry: waiting.length > 0,
    paused: status.paused,
    trouble: offline || waiting.length > 0 || status.paused || slow,
  }
}

/** Ticks once a second while `on`, so the seconds in the banner move. */
function useSecondTick(on: boolean): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!on) return
    setNow(Date.now())
    const t = setInterval(() => setNow(Date.now()), 1_000)
    return () => clearInterval(t)
  }, [on])
  return on ? now : Date.now()
}

/**
 * How far a burst of uploads has got, while one is going, and what it is
 * doing right now (bannerText above).
 *
 * A Bulk Add of sixty photos sends one at a time for several minutes, and the
 * only sign of it was "Uploading…" in the header — the same word for one SKU
 * as for sixty, with nothing to say the phone must stay open (India, 2-8 Dec).
 *
 * The burst is every draft seen still moving since the queue was last empty:
 * a draft joins it when it is waiting or uploading, stays in it once sent,
 * and the whole burst is forgotten the moment nothing is moving. So a second
 * Bulk Add mid-way adds to the total rather than starting the count again,
 * and a draft deleted meanwhile drops out of both numbers. Opened mid-burst,
 * it starts with what was sent after the oldest waiting draft was made, so
 * the count reads 23 of 60 rather than 0 of 37. Only shown with more than one
 * still to go — for a single SKU the header already says it — unless that one
 * is in trouble (offline, slow, retrying, paused), which the header does not say.
 */
export function BurstProgress({ drafts }: { drafts: QueuedDraft[] }) {
  const moving = drafts.filter((d) => !d.settled && d.status !== 'pushed' && !isStuck(d))
  const [burst, setBurst] = useState<readonly string[]>([])
  const status = useSyncExternalStore(onUploadStatus, uploadStatus, uploadStatus)
  const now = useSecondTick(moving.length > 0)
  let next: string[] = []
  if (moving.length > 0) {
    let seed: string[] = []
    if (burst.length === 0) {
      const start = Math.min(...moving.map((d) => Date.parse(d.created_at) || Infinity))
      seed = drafts
        .filter((d) => (d.settled || d.status === 'pushed') && d.pushed_at && Date.parse(d.pushed_at) >= start)
        .map((d) => d.draft_id)
    }
    next = [...new Set([...burst, ...seed, ...moving.map((d) => d.draft_id)])]
  }
  // Adjusted during render, React's pattern for state that follows props: no
  // effect, so the count is never a frame behind the list under it.
  if (next.length !== burst.length || next.some((id, i) => id !== burst[i])) setBurst(next)

  if (moving.length === 0) return null
  // Counted from the burst's own list, not from the drafts on screen: a draft
  // that lands is taken over by the listing and deleted within seconds, so
  // counting what is still in the queue left "sent" near zero all the way
  // through a 60-photo batch (review, 29 Nov). Gone or pushed is sent; stuck
  // is still owed.
  const movingIds = new Set(moving.map((d) => d.draft_id))
  const stuckIds = new Set(drafts.filter((d) => !d.settled && isStuck(d)).map((d) => d.draft_id))
  const total = next.length
  const sent = next.filter((id) => !movingIds.has(id) && !stuckIds.has(id)).length
  const text = bannerText(drafts, status, now, moving.length > 1 ? { sent, total } : null)
  if (moving.length <= 1 && !text.trouble) return null
  return (
    <div
      role="status"
      aria-live="polite"
      className="text-xs text-info bg-info-tint border border-line2 rounded-lg px-3 py-2.5 space-y-2"
    >
      {text.paused && <p data-testid="paused-note">{PAUSED_TEXT}</p>}
      <div className="flex items-start gap-2">
        <p className="font-medium flex-1 min-w-0">{text.main}</p>
        {text.retry && (
          <button
            type="button"
            onClick={() => retryNow()}
            className="shrink-0 min-h-8 -my-1 px-2.5 rounded-md border border-line2 bg-raised text-fg text-xs font-medium"
          >
            Retry now
          </button>
        )}
      </div>
      {text.sub && <p>{text.sub}</p>}
      {moving.length > 1 && (
        <div
          className="h-1.5 rounded-full bg-sunken overflow-hidden"
          role="progressbar"
          aria-label="Upload progress"
          aria-valuemin={0}
          aria-valuemax={total}
          aria-valuenow={sent}
        >
          <div
            className="h-full rounded-full bg-accent transition-[width]"
            style={{ width: `${total ? Math.round((sent / total) * 100) : 0}%` }}
          />
        </div>
      )}
    </div>
  )
}

/**
 * The live record for this draft, if a refresh has been done: same number,
 * and the same push where the backend says which push it was. Another
 * phone's product under this number is not this draft's (29 Nov).
 */
function liveFor(live: ListingState | null, identifier: string, key?: string | null): LiveVariant | null {
  return (
    live?.variants.find(
      (v) => v.identifier === identifier && (!key || v.push_key === undefined || v.push_key === key),
    ) ?? null
  )
}

/**
 * The same variation on the listing, by TikTok's id where there is one.
 *
 * Not by identifier alone: a restored variation carries the identifier of the
 * removed one it replaces, and both can be in one read.
 */
function sameVariant(a: LiveVariant, b: LiveVariant): boolean {
  if (a.removed) return false
  if (b.tiktok_sku_id) return a.tiktok_sku_id === b.tiktok_sku_id
  return b.identifier !== '' && a.identifier === b.identifier
}

/**
 * The listing with one variation's stock changed to `after`.
 *
 * The total moves by the same amount. The backend builds it as available plus
 * sold, held, unrecognised and returning (Product.gs, `stock_total`), and a
 * stock change moves only the first of those.
 */
function withStock(state: ListingState, v: LiveVariant, after: number): ListingState {
  return {
    ...state,
    variants: state.variants.map((x) => {
      if (!sameVariant(x, v) || x.stock_available === null) return x
      const by = after - x.stock_available
      return {
        ...x,
        stock_available: after,
        stock_total: x.stock_total === null ? null : x.stock_total + by,
      }
    }),
  }
}




/**
 * A variation this phone has no draft for: pushed from another phone, or added
 * in Seller Center. Read from the backend and TikTok, so what it can show is
 * what they know — TikTok's picture, the identifier, stock, review state — and
 * it can be removed like any other.
 */
function RemoteRow({
  v,
  onRemove,
  onAdjust,
  onRestore,
}: {
  v: LiveVariant
  onRemove: (v: LiveVariant) => void
  onAdjust: (v: LiveVariant) => void
  /** Only on a removed row that still has enough recorded to put back. */
  onRestore?: () => void
}) {
  // `buyable` is the backend's answer to "can somebody buy this right now",
  // decided from the version TikTok serves to buyers. It is the only thing
  // that may be drawn as Live. The product's own review state is no longer
  // consulted: a product can read ACTIVATE while the variation added to it
  // three minutes ago is still pending, which is exactly what told Brien a
  // variation was live when it was not.
  const badge = variantBadge(v)

  /**
   * A Seller Center variation can have its stock changed too, addressed by
   * TikTok's own id rather than by an identifier it does not have.
   *
   * It was read-only because the backend matched on our seller_sku, which such
   * a row has none of. On a listing the team has been running for a while most
   * of the variations are these, so "can we update the qty for items not
   * created on the app" was really "can we use this at all".
   */
  const canAdjust = v.on_tiktok && !v.removed && v.stock_available !== null && Boolean(v.tiktok_sku_id)
  const canRemove = v.on_tiktok && Boolean(v.tiktok_sku_id) && !v.removed
  const studio = useSkin() === 'studio'

  return (
    <VariantRow
      identifier={v.identifier}
      name={v.variant}
      photo={
        v.image_url ? (
          <img
            src={v.image_url}
            alt=""
            className={studio ? `${STUDIO_PHOTO} object-cover` : 'w-12 h-12 rounded-lg object-cover shrink-0'}
          />
        ) : (
          <div
            className={`${
              studio ? STUDIO_PHOTO : 'w-12 h-12 rounded-lg shrink-0'
            } bg-chip flex items-center justify-center text-ghost text-[10px]`}
          >
            {v.external ? 'SC' : '—'}
          </div>
        )
      }
      price={v.price}
      stock={
        // No figure is not zero. A Seller Center variation TikTok had not
        // matched read "0 left" while it was selling; with no figure it says
        // what state it is in instead, as our own rows do.
        v.external && v.stock_available !== null ? (
          soldOut(v) ? (
            <span className="text-bad font-semibold tracking-wide shrink-0">SOLD OUT</span>
          ) : (
            <span className="text-fg2 shrink-0">{v.stock_available} left</span>
          )
        ) : (
          <StockState v={v} />
        )
      }
      meta={variantMeta(v)}
      chips={<MetaChips v={v} />}
      badge={<span className={`text-[12px] ${badge.cls}`}>{badge.text}</span>}
      status={<StatusLine state={<StateWord v={v} />} cost={costText(v)} who={v.created_by} external={v.external} />}
      stockChip={<StockChip v={v} />}
      {...(canAdjust ? { onOpen: () => onAdjust(v) } : {})}
      {...(canRemove
        ? { onDelete: () => onRemove(v), deleteLabel: `Remove ${v.identifier || v.variant} from TikTok` }
        : {})}
    >
      {onRestore && (
        <button
          onClick={onRestore}
          className={`mt-1 ${studio ? 'text-xs px-3 min-h-11' : 'text-[11px] px-2.5 min-h-8'} inline-flex items-center gap-1 rounded-lg bg-chip hover:bg-raised text-fg2`}
        >
          <Icon name="refresh" size={14} />
          Put {v.identifier} back
        </button>
      )}
    </VariantRow>
  )
}

/** The waits before each retry of a busy write: about 2, 4 and 6 seconds. */
const BUSY_RETRY_MS = [2_000, 4_000, 6_000]

/**
 * Refusals that mean TikTok's figure is not the one this sheet was opened on:
 * an exact set from a stale number, a step that would go below 1 after sales,
 * a price changed since. Nothing was changed, and the figure needs reading.
 */
const MOVED_SINCE = new Set(['TS-STK-12', 'TS-STK-14', 'TS-PRC-07', 'TS-CST-04'])

/**
 * Refusals that come after TikTok accepted the write, or may have: the read
 * back failed (TS-STK-18; TS-PRD-02 from a backend that predates it), the
 * write got no clear answer — a gateway page, a server error (TS-STK-19), the
 * figure read back is not the one asked for (TS-STK-06, TS-STK-07, TS-PRC-11),
 * the price could not be read back (TS-PRC-10), or this very tap already
 * reached TikTok unconfirmed (TS-STK-13). Each is treated as a lost reply:
 * the sheet locks and the listing is read, because another tap here is how a
 * +10 lands twice.
 */
const MAY_HAVE_LANDED = new Set([
  'TS-STK-18', 'TS-STK-19', 'TS-PRD-02', 'TS-STK-06', 'TS-STK-07', 'TS-STK-13', 'TS-PRC-10', 'TS-PRC-11',
  // A cost written to some of a variation's records and not all.
  'TS-CST-05',
])

/**
 * One key per tap, sent with every attempt of that tap.
 *
 * `crypto.randomUUID` needs a secure context and iOS 15.4 or later. The
 * fallback only has to be unique on this phone for the six hours the backend
 * remembers a key, which the time and two random draws comfortably are.
 */
function tapKey(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  } catch {
    // Outside a secure context it throws rather than being absent.
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`
}

/** A price as whole cents, so "12.9" and "12.90" are one price. Null when it is not a number. */
function centsOf(text: string): number | null {
  const t = text.trim()
  const n = Number(t)
  return t && Number.isFinite(n) ? Math.round(n * 100) : null
}

/**
 * A cost as one comparable value: '' for none, else whole cents and the
 * currency, so "4.2" and "4.20" SGD are one cost and 4.20 USD another. The
 * backend's costKey_ says the same.
 */
export function costKeyOf(cost: string | null | undefined, currency: string | null | undefined): string {
  const cents = centsOf(String(cost ?? ''))
  return cents === null ? '' : `${cents} ${costCurrencyOf(currency)}`
}

/** SGD, USD or CNY, read as the backend reads it (see tiktok-rules). */
export { costCurrencyOf }

/** "S$4.20", "US$3.00", "CN¥21.84", or "no cost": what a cost change says it went from and to. */
export function costSaid(cost: string | null | undefined, currency: string | null | undefined): string {
  const cents = centsOf(String(cost ?? ''))
  return cents === null ? 'no cost' : `${COST_SYMBOL[costCurrencyOf(currency)]}${(cents / 100).toFixed(2)}`
}

/**
 * Stock and price for one live variation.
 *
 * Stock moves by steps both ways. Taking stock off used to mean "set an exact
 * number" worked out from the screen, and a harness showed where that goes:
 * the screen said 10, the operator meant to take 4 off and set 6, and TikTok —
 * sold down to 3 by then — was RAISED to 6. A step sends a delta, which the
 * backend applies to what TikTok holds at that moment. The exact set stays,
 * and carries the number it was worked out from, so the backend refuses it
 * rather than write over sales it never saw.
 *
 * Every tap carries one key, sent again with each retry of that tap and never
 * with another. Only a busy refusal is retried — the backend refused it before
 * doing anything. A reply that never came is never retried: the write may have
 * landed, and sending it again is how +10 became +20.
 */
export function StockSheet({
  v,
  listingId,
  onClose,
  onDone,
  onUnknown,
  onStale,
  costCurrenciesHere = [],
}: {
  v: LiveVariant
  listingId: string | null
  /** The currencies the listing's other variations' costs are in, most common first (mixed-currency warning). */
  costCurrenciesHere?: readonly CostCurrency[]
  onClose: () => void
  /**
   * After TikTok has confirmed a change. `changed` is TikTok's own figure, for
   * a caller that wants to show it before its next read of the listing.
   */
  onDone: (
    note: string,
    changed?: { stock_available?: number; price?: string; cost?: string; cost_currency?: string },
  ) => Promise<void>
  /**
   * A write whose reply never came, and which may have landed. The caller
   * reads the listing back; the sheet never sends the write again. A caller
   * that returns what it read lets the sheet say how the check ended.
   */
  onUnknown?: () => void | Promise<LiveVariant | null>
  /**
   * The backend refused because TikTok has moved since this sheet's figure
   * was read. The caller reads the listing again so the sheet shows what
   * TikTok holds now — otherwise every retry from here sent the same stale
   * number and was refused again.
   */
  onStale?: () => void
}) {
  const [photoOpen, setPhotoOpen] = useState(false)
  const closePhoto = useCallback(() => setPhotoOpen(false), [])
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  /** Said while a busy write waits for its next try. */
  const [retrying, setRetrying] = useState('')
  /** A write that may have landed. Nothing more is sent from this sheet once set. */
  const [unknown, setUnknown] = useState('')
  const [exact, setExact] = useState('')
  const [mode, setMode] = useState<'add' | 'set'>('add')
  const [priceText, setPriceText] = useState(v.price)
  /**
   * The cost, editable after listing (Brien, 6 Dec: "sometimes we enter
   * wrongly or we didn't know the cost when we were listing"). Starts on the
   * cost on record and its currency; with none on record, on the currency this
   * phone last typed a cost in, as the listing form does.
   */
  const [costText, setCostText] = useState(v.cost ?? '')
  const [costCurrency, setCostCurrency] = useState<CostCurrency>(
    v.cost ? costCurrencyOf(v.cost_currency) : usableCostCurrency(rememberedCostCurrency()),
  )
  const currencyQuestion = useCurrencyQuestion()
  const pickCostCurrency = (c: CostCurrency) => {
    setCostCurrency(c)
    markCostCurrencyChosen()
  }
  const [confirming, setConfirming] = useState(false)
  /** Between two tries of a busy write: nothing is in flight, so it may be closed. */
  const [waiting, setWaiting] = useState(false)
  /** Closed or gone: a busy write waiting for its next try must not make it. */
  const abandoned = useRef(false)
  /**
   * Studio's confirmation chip, "+5 sent · now 7" (design canvas, 30 Nov):
   * the step that went and TikTok's figure after it. Classic never shows it.
   */
  const [sent, setSent] = useState('')
  const studio = useSkin() === 'studio'
  useEffect(() => {
    // Reset on mount as well: StrictMode mounts twice in development, and
    // the first unmount would leave the sheet abandoned from the start.
    abandoned.current = false
    return () => {
      abandoned.current = true
    }
  }, [])
  const locked = busy !== '' || unknown !== ''
  // Locked while a write is actually out, so a reply cannot land on a sheet
  // nobody is looking at. Not while it only waits to try again: the sheet
  // covers the whole app, and three busy replies kept it up for two minutes.
  const canClose = busy === '' || waiting
  const close = () => {
    abandoned.current = true
    onClose()
  }
  useDismiss(canClose ? close : () => {})

  const now = v.stock_available ?? 0
  const label = v.identifier || v.variant

  // The same gate as stock: the sheet only opens on a variation with stock to
  // show, which means a live one. Not the listing's status as well — that is
  // read from the copy under review, which is what a listing is for most of a
  // stream, and the price would have been hidden exactly when it is needed.
  // TikTok's own rule (ACTIVATE only) is checked by the backend against the
  // live copy, and its refusal says so.
  const priceOffered = v.stock_available !== null && !v.removed
  const currentCents = centsOf(v.price)
  const currentText = currentCents === null ? v.price : (currentCents / 100).toFixed(2)
  const priceProblem = validatePrice(priceText)[0]?.message ?? ''
  const nextCents = priceProblem ? null : centsOf(priceText)
  const nextText = nextCents === null ? '' : (nextCents / 100).toFixed(2)
  const priceChanged = nextCents !== null && nextCents !== currentCents
  /**
   * A slip of the thumb that is still a valid price: 99 for 9.90, 1.29 for
   * 12.90. More than three times the current price, or under a third of it,
   * asks once more before it is sent.
   */
  const farOff =
    priceChanged &&
    currentCents !== null &&
    currentCents > 0 &&
    nextCents !== null &&
    (nextCents > currentCents * 3 || nextCents * 3 < currentCents)

  /**
   * The cost is ours, never TikTok's, so it is offered on any variation of
   * ours whatever its state on TikTok — but not on one added in Seller Center
   * (no record of ours to hold it), nor by a backend too old to send a cost.
   */
  const costOffered = !v.external && v.cost !== undefined
  const costOnRecord = v.cost ?? ''
  const costProblem = costText.includes(',')
    ? 'Use a point for decimals, and no commas: 1500, not 1,500.'
    : (validateCost(costText)[0]?.message ?? '')
  const costChanged = !costProblem && costKeyOf(costText, costCurrency) !== costKeyOf(costOnRecord, v.cost_currency)
  const clearing = costChanged && costText.trim() === ''
  const costAction = !costChanged
    ? 'Save cost'
    : clearing
      ? 'Clear cost'
      : centsOf(costOnRecord) === null
        ? `Set ${costSaid(costText, costCurrency)}`
        : `Change to ${costSaid(costText, costCurrency)}`

  /**
   * Send one write. Retry it while the backend is busy, and in no other case.
   *
   * LISTING_BUSY is the lock refusing before anything ran, so the same request
   * again is safe — and the backend's own message promises a retry, which
   * nothing used to make. An answer that never arrived is the opposite case:
   * it is reported, handed to `onUnknown` to read back, and left alone.
   */
  async function write<T>(
    send: () => Promise<T>,
    saying: string,
    what: string,
    /** Where a change that may have landed would be, and how the check reads. */
    lost: { where: string; figure?: string; checked: (now: LiveVariant) => string } = {
      where: 'on TikTok',
      checked: (now) =>
        `Checked: TikTok now shows ${now.stock_available ?? 0} left at $${now.price}. If that ` +
        'includes your change, it is done. To change it again, close this and open it again.',
    },
  ): Promise<T | null> {
    setBusy(saying)
    setError('')
    setSent('')
    try {
      for (let attempt = 0; ; attempt++) {
        try {
          return await send()
        } catch (e: unknown) {
          if (e instanceof ApiError && e.code === 'LISTING_BUSY' && attempt < BUSY_RETRY_MS.length) {
            setRetrying(
              `Another change is saving first. Retrying (${attempt + 1} of ${BUSY_RETRY_MS.length})… ` +
                'Nothing has been changed yet; you can close this.',
            )
            setWaiting(true)
            await new Promise((resolve) => setTimeout(resolve, BUSY_RETRY_MS[attempt]))
            setWaiting(false)
            if (abandoned.current) return null
            continue
          }
          // An unanticipated failure on the backend (TS-UNC-00) can come after
          // TikTok's write landed — the read-back, our Sheet — so it is treated
          // like a lost reply: looked at, never resent.
          const mayHaveLanded =
            e instanceof ApiError &&
            (e.isOutcomeUnknown || e.code === 'TS-UNC-00' || MAY_HAVE_LANDED.has(String(e.code)))
          if (mayHaveLanded) {
            setUnknown(
              `Outcome unknown: ${(e as ApiError).isOutcomeUnknown ? 'no reply came' : 'the backend failed partway'}, ` +
                `so the ${what} may already be ${lost.where}. It was not sent again. Checking the listing…` +
                ((e as ApiError).isOutcomeUnknown ? '' : ` (${(e as ApiError).display})`),
            )
            const checked = onUnknown?.()
            if (checked && typeof (checked as Promise<unknown>).then === 'function') {
              void (checked as Promise<LiveVariant | null>).then((now) => {
                if (abandoned.current) return
                setUnknown(
                  now
                    ? lost.checked(now)
                    : `Could not check the listing: no reply. Close this, tap refresh, and look at the ${lost.figure ?? 'figure'} ` +
                        'before changing it again.',
                )
              })
            }
          } else if (e instanceof ApiError && e.code === 'LISTING_BUSY') {
            setError(
              `Still busy after ${BUSY_RETRY_MS.length} retries. Nothing was changed — try again in a minute.`,
            )
          } else if (e instanceof ApiError && e.status === 400 && /^Unknown action/.test(e.message)) {
            // The app updates itself the moment it is published; the backend
            // only when somebody pastes it into Apps Script. Between the two,
            // a new action reaches a backend that has never heard of it.
            setError(
              `This ${what} needs the updated backend, which has not been pasted into Apps Script yet. ` +
                'Nothing was changed.',
            )
          } else {
            setError(e instanceof ApiError ? e.display : String(e))
            if (e instanceof ApiError && MOVED_SINCE.has(String(e.code))) {
              // The typed number was worked out from the old figure. Left in
              // the box, one more tap sent it against the new figure, past the
              // check, and wrote over the sales the refusal was about.
              setExact('')
              onStale?.()
            }
          }
          return null
        }
      }
    } finally {
      setRetrying('')
      setWaiting(false)
      setBusy('')
    }
  }

  /**
   * What was typed in this sheet's other boxes and not sent. Saving one closes
   * the sheet, so a price typed beside a cost (or the reverse) would otherwise
   * be dropped without a word (review, 6 Dec).
   */
  function unsent(saved: 'stock' | 'price' | 'cost'): string {
    const left: string[] = []
    if (saved !== 'stock' && exact.trim() !== '') left.push(`stock ${exact.trim()}`)
    if (saved !== 'price' && priceOffered && priceText.trim() !== '' && centsOf(priceText) !== currentCents)
      left.push(`price ${priceText.trim()}`)
    if (saved !== 'cost' && costOffered && costKeyOf(costText, costCurrency) !== costKeyOf(costOnRecord, v.cost_currency))
      left.push(costText.trim() === '' ? 'cost (cleared)' : `cost ${costSaid(costText, costCurrency)}`)
    return left.length ? ` Not saved: ${left.join(', ')} was typed but not sent. Open it again to save it.` : ''
  }

  async function changeStock(body: { delta: number } | { absolute: number; expected_before: number }) {
    if (!listingId) return
    const key = tapKey()
    const r = await write(
      () =>
        api.setStock({
          listing_id: listingId,
          identifier: v.identifier,
          tiktok_sku_id: v.tiktok_sku_id,
          ...body,
          idempotency_key: key,
        }),
      'Changing stock on TikTok…',
      'stock change',
    )
    // TikTok's number, not ours. "Set to 31" is a promise; "31 left" is a fact.
    if (r)
      setSent(
        'delta' in body
          ? `${body.delta > 0 ? '+' : '−'}${Math.abs(body.delta)} sent · now ${r.after}`
          : `Set to ${body.absolute} · now ${r.after}`,
      )
    if (r)
      await onDone(`${r.identifier || v.variant}: ${r.after} left, was ${r.before}.${unsent('stock')}`, {
        stock_available: r.after,
      })
  }

  async function savePrice() {
    if (!listingId || !priceChanged) return
    if (farOff && !confirming) {
      setConfirming(true)
      return
    }
    setConfirming(false)
    const r = await write(
      () =>
        api.setPrice({
          listing_id: listingId,
          identifier: v.identifier,
          tiktok_sku_id: v.tiktok_sku_id,
          price: nextText,
          expected_before: v.price,
        }),
      'Changing the price on TikTok…',
      'price change',
    )
    if (!r) return
    const name = r.identifier || label
    if (r.unchanged) {
      await onDone(`${name} is already $${r.after} on TikTok. Nothing was changed.${unsent('price')}`, {
        price: r.after,
      })
      return
    }
    // TikTok's figure, read back from what buyers see.
    await onDone(
      `${name}: now $${r.after}, was $${r.before}.` +
        (r.pending_price
          ? ` The listing's copy under review still shows $${r.before}. Pushes from this app keep $${r.after}; check this price again once TikTok finishes reviewing the listing.`
          : '') +
        unsent('price'),
      { price: r.after },
    )
  }

  /**
   * Set, change or clear the cost. Ours only: the backend writes the SKUs tab
   * and the Log, never TikTok. Absolute, with the cost this sheet showed, so a
   * correction made on another phone since is refused rather than undone.
   */
  async function saveCost() {
    if (!listingId || !costChanged) return
    // Known before anything is sent, so it is a fact and not a guess: with no
    // connection the request never leaves the phone. (Offline partway through
    // is still "outcome unknown", below.)
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setError('No connection: the cost was not sent, so nothing was changed. Try again when online.')
      return
    }
    // A cost is saved in a currency someone chose: asked once per phone (Brien, 10 Dec).
    const currency = costText.trim() ? await currencyQuestion.confirm(costCurrency, costText) : costCurrency
    if (!currency) return
    if (currency !== costCurrency) setCostCurrency(currency)
    const r = await write(
      () =>
        api.setCost({
          listing_id: listingId,
          identifier: v.identifier,
          tiktok_sku_id: v.tiktok_sku_id,
          cost: costText.trim(),
          cost_currency: currency,
          expected_before: costOnRecord,
          expected_currency: v.cost_currency ?? '',
        }),
      'Saving the cost…',
      'cost change',
      {
        where: 'saved',
        figure: 'cost',
        checked: (now) =>
          `Checked: the cost on record is now ${costSaid(now.cost, now.cost_currency)}. If that is your change, ` +
          'it is done. To change it again, close this and open it again.',
      },
    )
    if (!r) return
    const name = r.identifier || label
    const after = costSaid(r.cost, r.cost_currency)
    const hadCost = centsOf(String(r.before_cost ?? '')) !== null
    const hasCost = centsOf(String(r.cost ?? '')) !== null
    const what = r.unchanged
      ? hasCost
        ? `${name} already has ${after} on record. Nothing was changed.`
        : `${name} already has no cost on record. Nothing was changed.`
      : (!hasCost
          ? `${name}: cost cleared (was ${costSaid(r.before_cost, r.before_currency)}).`
          : !hadCost
            ? `${name}: cost set to ${after}.`
            : `${name}: cost now ${after}, was ${costSaid(r.before_cost, r.before_currency)}.`) +
        ' Orders and the purchase order use it from their next refresh.'
    await onDone(what + unsent('cost'), { cost: r.cost, cost_currency: r.cost_currency })
  }

  /** The cost box, its save button and what it is for. Both styles. */
  const costEditor = (button: string, help: string) => (
    <>
      <CostField
        cost={costText}
        onCost={(c) => setCostText(c)}
        currency={costCurrency}
        onCurrency={pickCostCurrency}
        label="Cost each"
        disabled={locked}
      />
      {costChanged && (
        <MixedCurrencyNote cost={costText} currency={costCurrency} others={costCurrenciesHere} onSwitch={pickCostCurrency} />
      )}
      {currencyQuestion.question}
      <button
        onClick={() => void saveCost()}
        disabled={locked || !costChanged}
        className={button}
      >
        {costAction}
      </button>
      <p className={help}>
        {centsOf(costOnRecord) === null ? 'No cost on record yet.' : `Now ${costSaid(costOnRecord, v.cost_currency)}.`}{' '}
        Never sent to TikTok. Orders and the purchase order use it for every order of this variation, past ones
        included. Each change is logged.
      </p>
    </>
  )

  // Busy, retrying, outcome unknown, refused, and what publishing means: the
  // same lines in both styles.
  const notes = (
    <>
      {busy && !retrying && <p className="text-xs text-info">{busy}</p>}
      {retrying && <p className="text-xs text-warn">{retrying}</p>}
      {unknown && (
        <p className="text-xs text-warn bg-warn-tint border border-warn-line rounded-lg px-3 py-2">
          {unknown}
        </p>
      )}
      {error && <p className="text-xs text-bad">{error}</p>}
      <p className="text-xs text-ghost">
        Stock and price changes publish immediately. Adding a variation is what sends the
        listing back through review; this does not.
      </p>
    </>
  )

  if (studio) {
    /**
     * Studio's sheet, as the design canvas draws it (30 Nov): photo, name and
     * the stock in big green; solid +1 +5 +10 +20; outlined −1 −5 −10 and
     * Exact in one row; then the price, its button saying which way it moves;
     * then the cost, shown for reference. Every control and refusal of the
     * Classic sheet is here, wired to the same handlers — only the look moved.
     */
    const eyebrow = 'font-mono text-[11px] tracking-[0.12em] uppercase text-muted'
    const name = nameWithoutIdentifier(v.variant, v.identifier) || v.variant
    // Which way the price moves, said on the button: "Drop to $21.90" reads
    // as a decision, where "Save price" made the operator work it out.
    const priceAction = !priceChanged
      ? 'Save price'
      : currentCents === null
        ? `Set to $${nextText}`
        : nextCents! < currentCents
          ? `Drop to $${nextText}`
          : `Raise to $${nextText}`
    return (
      <div className="fixed inset-0 z-40 flex items-end sm:items-center justify-center">
        <div className="absolute inset-0 bg-scrim" onClick={canClose ? close : undefined} />
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`${priceOffered ? 'Stock and price' : 'Stock'} for ${label}`}
          className="relative w-full sm:max-w-[390px] max-h-full overflow-y-auto bg-surface border-t sm:border border-line rounded-t-[2rem] sm:rounded-[2rem] px-[18px] pt-2.5 pb-[max(1.375rem,env(safe-area-inset-bottom))] space-y-4"
        >
          {photoOpen && v.image_url && <PhotoViewer src={v.image_url} alt={label} onClose={closePhoto} />}
          <span aria-hidden="true" className="block mx-auto w-10 h-[5px] rounded-full bg-line3" />
          <div className="flex items-start gap-3">
            {v.image_url ? (
              <button
                type="button"
                onClick={() => setPhotoOpen(true)}
                aria-label={`Show photo of ${label} full screen`}
                className="w-16 h-16 rounded-[18px] overflow-hidden shrink-0"
              >
                <img src={v.image_url} alt="" className="w-full h-full object-cover" />
              </button>
            ) : (
              <div className="w-16 h-16 rounded-[18px] shrink-0 bg-chip flex items-center justify-center text-ghost text-xs">
                {v.external ? 'SC' : '—'}
              </div>
            )}
            <div className="min-w-0 flex-1">
              <p className="text-lg font-semibold text-fg leading-snug break-words">
                <span className="font-mono font-bold text-identifier">{v.identifier || 'Seller Center'}</span>{' '}
                {name}
              </p>
              {/* Sold out says so in red: green "0 left" read as fine. */}
              <p className={`mt-1.5 text-[22px] font-bold leading-tight tabular-nums ${now > 0 ? 'text-ok' : 'text-bad'}`}>
                {now > 0 ? `${now} left on TikTok` : 'Sold out on TikTok'}
              </p>
              {v.sold !== null && v.sold > 0 && <p className="text-[13px] text-faint mt-0.5">{v.sold} sold</p>}
            </div>
            <button
              onClick={close}
              disabled={!canClose}
              className="min-h-11 min-w-11 rounded-full bg-chip2 inline-flex items-center justify-center text-muted shrink-0 disabled:opacity-40"
              aria-label="Close"
            >
              <Icon name="close" size={16} />
            </button>
          </div>

          {mode === 'add' ? (
            <div className="space-y-2">
              <p className={eyebrow}>Add stock</p>
              <div className="grid grid-cols-4 gap-2">
                {[1, 5, 10, 20].map((n) => (
                  <button
                    key={n}
                    onClick={() => void changeStock({ delta: n })}
                    disabled={locked}
                    aria-label={`Add ${n}`}
                    className="min-h-14 rounded-[16px] bg-fg text-ink disabled:opacity-40 text-[17px] font-bold"
                  >
                    +{n}
                  </button>
                ))}
              </div>
              {sent && (
                <p
                  role="status"
                  className="inline-flex items-center min-h-[30px] px-3 rounded-full bg-ok-tint text-ok text-[13px] tabular-nums"
                >
                  {sent}
                </p>
              )}
              <p className={`${eyebrow} pt-1.5`}>Take off</p>
              <div className="grid grid-cols-4 gap-2">
                {[1, 5, 10].map((n) => {
                  // TikTok's floor is 1, as in Classic: greyed out on the
                  // number shown, refused by name if sales got there first.
                  const belowFloor = now - n < 1
                  return (
                    <button
                      key={n}
                      onClick={() => void changeStock({ delta: -n })}
                      disabled={locked || belowFloor}
                      aria-label={`Take ${n} off`}
                      title={belowFloor ? `Only ${now} left, and TikTok cannot go below 1` : undefined}
                      className="min-h-12 rounded-[16px] border border-line3 bg-transparent hover:bg-chip disabled:opacity-40 text-[15px] text-fg2"
                    >
                      −{n}
                    </button>
                  )
                })}
                {/* Classic's "Set an exact number instead", as the fourth
                    take-off button the design gives it. */}
                <button
                  onClick={() => setMode('set')}
                  disabled={locked}
                  aria-label="Exact number"
                  className="min-h-12 rounded-[16px] border border-line3 bg-transparent hover:bg-chip disabled:opacity-40 text-[13px] text-fg2"
                >
                  Exact
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-2">
              <label htmlFor="stock-sheet-exact" className={`block ${eyebrow}`}>
                Exact stock
              </label>
              <div className="flex items-center gap-2">
                <input
                  id="stock-sheet-exact"
                  inputMode="numeric"
                  value={exact}
                  onChange={(e) => setExact(e.target.value)}
                  placeholder={String(now)}
                  aria-label="Exact stock"
                  className="flex-1 min-w-0 bg-sunken border border-line rounded-[16px] px-4 h-[52px] text-lg text-fg tabular-nums outline-none focus:border-accent"
                />
                <button
                  onClick={() => void changeStock({ absolute: Number(exact), expected_before: now })}
                  disabled={locked || !/^\d+$/.test(exact.trim()) || Number(exact) < 1}
                  className="min-h-[52px] px-5 rounded-[16px] bg-fg text-ink disabled:opacity-40 text-[15px] font-bold shrink-0"
                >
                  Set
                </button>
              </div>
              {sent && (
                <p
                  role="status"
                  className="inline-flex items-center min-h-[30px] px-3 rounded-full bg-ok-tint text-ok text-[13px] tabular-nums"
                >
                  {sent}
                </p>
              )}
              <p className="text-xs text-faint">
                1 to 99,999. TikTok cannot set a variation to zero — remove it instead. If sales
                have moved it off {now} by the time this arrives, nothing changes and you are told.
              </p>
              <button
                onClick={() => setMode('add')}
                disabled={locked}
                className="min-h-11 w-full text-xs text-muted underline disabled:opacity-40"
              >
                Back to adding and taking off
              </button>
            </div>
          )}

          {priceOffered && (
            <>
              <div className="h-px bg-hair" />
              <div className="space-y-2">
                <label htmlFor="stock-sheet-price" className={`block ${eyebrow}`}>
                  Price · buyers pay
                </label>
                <div className="flex items-center gap-2">
                  <input
                    id="stock-sheet-price"
                    inputMode="decimal"
                    value={priceText}
                    onChange={(e) => {
                      // As Classic: a decimal comma, and a typed "$", are read out.
                      setPriceText(e.target.value.replace(/,/g, '.').replace(/^\s*\$/, ''))
                      setConfirming(false)
                    }}
                    disabled={locked}
                    aria-label="New price"
                    className={`flex-1 min-w-0 bg-sunken border ${
                      priceChanged ? 'border-accent' : 'border-line'
                    } rounded-[16px] px-4 h-[52px] text-lg text-fg tabular-nums outline-none focus:border-accent disabled:opacity-60`}
                  />
                  <button
                    onClick={() => void savePrice()}
                    // Off while it asks, as in Classic: a double tap's second
                    // tap must not be the confirmation.
                    disabled={locked || !priceChanged || confirming}
                    className="min-h-[52px] px-[18px] rounded-[16px] bg-accent hover:bg-accent-hover disabled:opacity-40 text-[15px] font-bold text-ink whitespace-nowrap shrink-0"
                  >
                    {priceAction}
                  </button>
                </div>
                {/* The design's helper. "Tap again" only where the sheet
                    really asks again — a price far from the current one. */}
                <p className="text-xs text-faint tabular-nums">
                  Now ${currentText}.{farOff && !confirming ? ' You will be asked to confirm.' : ''} Goes live straight
                  away.
                </p>
                {confirming && currentCents !== null && nextCents !== null && (
                  <div className="space-y-2">
                    <p className="text-xs text-warn">
                      {nextCents > currentCents
                        ? `That is more than three times the current $${currentText}.`
                        : `That is under a third of the current $${currentText}.`}{' '}
                      Check it, then confirm if ${nextText} is right.
                    </p>
                    <button
                      onClick={() => void savePrice()}
                      disabled={locked}
                      className="min-h-[52px] w-full rounded-[16px] bg-warn-solid text-on-warn disabled:opacity-40 text-[15px] font-bold"
                    >
                      Yes, set ${nextText}
                    </button>
                  </div>
                )}
                {priceProblem && priceText.trim() !== v.price.trim() && (
                  <p className="text-xs text-bad">{priceProblem}</p>
                )}
              </div>
            </>
          )}

          {costOffered && (
            <>
              <div className="h-px bg-hair" />
              <div role="group" aria-labelledby="stock-sheet-cost" className="space-y-2">
                <p id="stock-sheet-cost" className={eyebrow}>
                  Cost each · never on TikTok
                </p>
                {costEditor(
                  'min-h-[52px] w-full rounded-[16px] bg-fg text-ink disabled:opacity-40 text-[15px] font-bold',
                  'text-xs text-faint',
                )}
              </div>
            </>
          )}

          {notes}
        </div>
      </div>
    )
  }

  return (
    <div className="fixed inset-0 z-40 flex items-end sm:items-center justify-center">
      <div className="absolute inset-0 bg-scrim" onClick={canClose ? close : undefined} />
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`${priceOffered ? 'Stock and price' : 'Stock'} for ${label}`}
        className="relative w-full sm:max-w-sm max-h-full overflow-y-auto bg-surface border-t sm:border border-line rounded-t-2xl sm:rounded-2xl p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] space-y-3"
      >
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1">
            <p className="text-xs font-mono text-identifier">{v.identifier || 'Seller Center'}</p>
            <p className="text-sm text-fg truncate">{v.variant}</p>
            <p className="text-xs text-faint mt-0.5">
              {now} left on TikTok
              {v.sold !== null && v.sold > 0 && ` · ${v.sold} sold`}
            </p>
          </div>
          <button
            onClick={close}
            disabled={!canClose}
            className="min-h-11 min-w-11 -mr-1 -mt-1 inline-flex items-center justify-center text-muted disabled:opacity-40"
            aria-label="Close"
          >
            <Icon name="close" size={18} />
          </button>
        </div>

        {mode === 'add' ? (
          <>
            {/* The amounts a factory run actually uses, both ways, and the
                same size both ways: taking stock off is as ordinary as adding
                it. One tap, no keyboard, no mental arithmetic. */}
            <div className="space-y-1.5">
              <p className="text-[11px] font-semibold tracking-wide text-muted uppercase">Add stock</p>
              <div className="grid grid-cols-4 gap-2">
                {[1, 5, 10, 20].map((n) => (
                  <button
                    key={n}
                    onClick={() => void changeStock({ delta: n })}
                    disabled={locked}
                    aria-label={`Add ${n}`}
                    className="min-h-12 rounded-xl bg-accent hover:bg-accent-hover disabled:opacity-40 text-[15px] font-semibold text-white"
                  >
                    +{n}
                  </button>
                ))}
              </div>
            </div>
            <div className="space-y-1.5">
              <p className="text-[11px] font-semibold tracking-wide text-muted uppercase">Take stock off</p>
              <div className="grid grid-cols-4 gap-2">
                {[1, 5, 10].map((n) => {
                  // TikTok's floor is 1. Greyed out on the number shown; the
                  // backend refuses by name if sales have got there first.
                  const belowFloor = now - n < 1
                  return (
                    <button
                      key={n}
                      onClick={() => void changeStock({ delta: -n })}
                      disabled={locked || belowFloor}
                      aria-label={`Take ${n} off`}
                      title={belowFloor ? `Only ${now} left, and TikTok cannot go below 1` : undefined}
                      className="min-h-12 rounded-xl border border-line3 bg-chip2 hover:bg-chip disabled:opacity-40 text-[15px] font-semibold text-fg"
                    >
                      −{n}
                    </button>
                  )
                })}
              </div>
            </div>
            <button
              onClick={() => setMode('set')}
              disabled={locked}
              className="min-h-11 w-full text-xs text-muted underline disabled:opacity-40"
            >
              Set an exact number instead
            </button>
          </>
        ) : (
          <>
            <div className="flex items-center gap-2">
              <input
                inputMode="numeric"
                value={exact}
                onChange={(e) => setExact(e.target.value)}
                placeholder={String(now)}
                aria-label="Exact stock"
                className="flex-1 min-w-0 bg-sunken border border-line rounded-lg px-3 h-12 text-sm text-fg outline-none focus:border-accent"
              />
              <button
                onClick={() => void changeStock({ absolute: Number(exact), expected_before: now })}
                disabled={locked || !/^\d+$/.test(exact.trim()) || Number(exact) < 1}
                className="min-h-12 px-4 rounded-xl bg-accent hover:bg-accent-hover disabled:opacity-40 text-[15px] font-semibold text-white shrink-0"
              >
                Set
              </button>
            </div>
            {/* TikTok's floor is 1, not 0. Said before somebody types 0 and
                waits, rather than after. */}
            <p className="text-xs text-ghost">
              1 to 99,999. TikTok cannot set a variation to zero — remove it instead. If sales
              have moved it off {now} by the time this arrives, nothing changes and you are told.
            </p>
            <button
              onClick={() => setMode('add')}
              disabled={locked}
              className="min-h-11 w-full text-xs text-muted underline disabled:opacity-40"
            >
              Back to adding and taking off
            </button>
          </>
        )}

        {priceOffered && (
          <div className="space-y-1.5 border-t border-hair pt-3">
            <p className="text-[11px] font-semibold tracking-wide text-muted uppercase">Price</p>
            <div className="flex items-center gap-2">
              <span className="text-sm text-faint shrink-0">$</span>
              <input
                inputMode="decimal"
                value={priceText}
                onChange={(e) => {
                  // A phone set to a comma-decimal region offers "," on the
                  // decimal keypad, and "$" is easy to type out of habit.
                  setPriceText(e.target.value.replace(/,/g, '.').replace(/^\s*\$/, ''))
                  setConfirming(false)
                }}
                disabled={locked}
                aria-label="New price"
                className="flex-1 min-w-0 bg-sunken border border-line rounded-lg px-3 h-12 text-sm text-fg tabular-nums outline-none focus:border-accent disabled:opacity-60"
              />
              <button
                onClick={() => void savePrice()}
                // Off while it asks: the second tap of a double tap landed on
                // this same button, by then reading "Confirm", and sent a
                // price nobody had looked at twice.
                disabled={locked || !priceChanged || confirming}
                className="min-h-12 px-4 rounded-xl bg-accent hover:bg-accent-hover disabled:opacity-40 text-[15px] font-semibold text-white shrink-0"
              >
                Save price
              </button>
            </div>
            {priceChanged && (
              <p className="text-xs text-fg2 tabular-nums">
                ${currentText} → ${nextText}
              </p>
            )}
            {confirming && currentCents !== null && nextCents !== null && (
              <div className="space-y-2">
                <p className="text-xs text-warn">
                  {nextCents > currentCents
                    ? `That is more than three times the current $${currentText}.`
                    : `That is under a third of the current $${currentText}.`}{' '}
                  Check it, then confirm if ${nextText} is right.
                </p>
                <button
                  onClick={() => void savePrice()}
                  disabled={locked}
                  className="min-h-12 w-full rounded-xl bg-warn-solid text-on-warn disabled:opacity-40 text-[15px] font-semibold"
                >
                  Yes, set ${nextText}
                </button>
              </div>
            )}
            {priceProblem && priceText.trim() !== v.price.trim() && (
              <p className="text-xs text-bad">{priceProblem}</p>
            )}
          </div>
        )}

        {/* The cost, inside this sheet only: Classic's rows and screens are
            unchanged. Same box as the listing form. */}
        {costOffered && (
          <div role="group" aria-labelledby="stock-sheet-cost-classic" className="space-y-1.5 border-t border-hair pt-3">
            <p id="stock-sheet-cost-classic" className="text-[11px] font-semibold tracking-wide text-muted uppercase">
              Cost each
            </p>
            {costEditor(
              'min-h-12 w-full rounded-xl bg-accent hover:bg-accent-hover disabled:opacity-40 text-[15px] font-semibold text-white',
              'text-xs text-ghost',
            )}
          </div>
        )}

        {notes}
      </div>
    </div>
  )
}

/**
 * One variation, as one row, for both kinds of row there are.
 *
 * Brien, 8 Sep: "the uxui now sucks. Image size seems wrong. Each row and font
 * size all suddenly don't look aligned and neat anymore." He was right, and no
 * single change caused it: the row took six today — a bigger photo, a sold
 * count, a cancelled count, SOLD OUT, a tappable stock figure, an affordance
 * for it — each landing in whichever of the TWO duplicated row markups it
 * touched. Nothing was ever redesigned. It accreted.
 *
 * So there is one row now, and it holds to three rules.
 *
 *   1. EVERY ROW IS THE SAME HEIGHT. It was three lines for a variation with
 *      nobody recorded against it and four for one with, so the list had no
 *      rhythm and the photo matched neither. Two lines of text, always,
 *      whatever is missing.
 *   2. THE PHOTO SETS THE HEIGHT and everything centres against it. A 56px
 *      photo against a text block of 48 or 64 floated high on one row and low
 *      on the next; 48px against a fixed two lines cannot.
 *   3. TWO TEXT SIZES, NOT ONE. Everything was 12px in four different greys,
 *      which is exactly why it read as mush. 13px for what identifies the
 *      variation, 11px for what qualifies it, so the size carries the
 *      hierarchy and the colours do not have to.
 *
 * The whole row is the control for changing stock, which is why there is no
 * plus icon and no dotted underline — both were tried today and both were
 * worse. A 48px full-width target beats a 12px squiggle, costs nothing
 * visually, and is what a list row does everywhere else. Delete is a sibling
 * rather than a nested button, so the markup is valid and the two targets
 * cannot overlap.
 */
function VariantRow({
  identifier,
  name,
  photo,
  price,
  stock,
  meta,
  chips,
  badge,
  status,
  stockChip,
  onOpen,
  onDelete,
  deleteLabel,
  children,
}: {
  identifier: string
  name: string
  photo: ReactNode
  price: string
  /** The stock state, already worded and coloured. */
  stock: ReactNode
  /** Sold, cancelled, who listed it: everything that qualifies the row. */
  meta: string
  /** The same, as coloured chips with the cost, shown instead in Studio. */
  chips?: ReactNode
  badge: ReactNode
  /** Studio's second line: state, cost, who listed it. */
  status?: ReactNode
  /** Studio's first chip: what is left, coloured by how much. */
  stockChip?: ReactNode
  /** Opens the stock sheet. Absent while there is no stock to change. */
  onOpen?: () => void
  onDelete?: () => void
  deleteLabel?: string
  /** An error and a retry, below the row rather than crammed inside it. */
  children?: ReactNode
}) {
  const studio = useSkin() === 'studio'
  if (studio) {
    return (
      <StudioRow
        identifier={identifier}
        name={name}
        photo={photo}
        price={price}
        status={status}
        stockChip={stockChip}
        chips={chips}
        {...(onOpen ? { onOpen } : {})}
        {...(onDelete ? { onDelete, deleteLabel } : {})}
      >
        {children}
      </StudioRow>
    )
  }
  /**
   * Read at arm's length, in a factory, holding a phone in one hand.
   *
   * Brien, 15 Sep: *"we could try to make some of the texts in the listing tab
   * bigger as it's all super small now. But don't spoil overall look."* Both
   * halves matter — an earlier pass at this scale made every row a different
   * size and he said the layout had stopped looking neat.
   *
   * So only the things somebody actually reads mid-broadcast grow, and the
   * hierarchy between them is preserved rather than flattened:
   *
   *   15px  identifier, name, price — what is called out on air
   *   13px  stock — the number a decision is made on
   *   12px  sold, refunded, who listed it — wanted, but not at a glance
   *
   * Two steps between the top and the bottom, as before. The type got bigger;
   * the relationships did not change.
   */
  const inner = (
    <>
      {photo}
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline gap-1.5">
          <span className="text-[15px] font-mono font-semibold text-identifier shrink-0">
            {identifier || '—'}
          </span>
          <span className="text-[15px] text-fg truncate">
            {nameWithoutIdentifier(name, identifier)}
          </span>
        </span>
        <span className="flex items-baseline gap-1.5 text-[13px] mt-0.5">
          {stock}
          {meta && <span className="text-[12px] text-ghost truncate">{meta}</span>}
        </span>
      </span>
      <span className="shrink-0 flex flex-col items-end gap-0.5 pl-1.5">
        {price && <span className="text-[15px] text-fg2 tabular-nums">${price}</span>}
        {badge}
      </span>
    </>
  )

  return (
    <li className="border-b border-hair last:border-0">
      <div className="flex items-stretch">
        {onOpen ? (
          <button
            onClick={onOpen}
            className="flex-1 min-w-0 flex items-center gap-3 py-2.5 text-left active:bg-chip rounded-lg"
            aria-label={`Stock and price for ${identifier || name}`}
          >
            {inner}
          </button>
        ) : (
          <div className="flex-1 min-w-0 flex items-center gap-3 py-2.5">{inner}</div>
        )}
        {onDelete && (
          <button
            onClick={onDelete}
            className="text-ghost hover:text-bad w-11 flex items-center justify-center shrink-0"
            aria-label={deleteLabel}
          >
            <Icon name="trash" size={16} />
          </button>
        )}
      </div>
      {children && <div className="pb-2 -mt-1 pl-[3.375rem]">{children}</div>}
    </li>
  )
}

/** Studio's row photo: a square that fills the card's height (29 Nov). */
const STUDIO_PHOTO = 'w-[72px] h-[72px] rounded-[14px] shrink-0'

/**
 * A variation as a card, Studio's row (design canvas, 29 Nov).
 *
 * Brien: "i like the bottom row part [the coloured chips]… the top row prefix
 * and item name is too big… make the font smaller… the on listing photos seem
 * a bit small, given that the top and bottom of the photo is empty space". So
 * the photo grows to the card's full height, the name drops to 14 px and
 * truncates, and three short lines carry the rest: what it is and costs, then
 * its state and cost, then the chips.
 *
 * The same targets as Classic: the card opens the stock and price sheet, and
 * the bin is its own button beside it, never nested.
 */
function StudioRow({
  identifier,
  name,
  photo,
  price,
  status,
  stockChip,
  chips,
  onOpen,
  onDelete,
  deleteLabel,
  children,
}: {
  identifier: string
  name: string
  photo: ReactNode
  price: string
  status: ReactNode
  stockChip: ReactNode
  chips: ReactNode
  onOpen?: () => void
  onDelete?: () => void
  deleteLabel?: string | undefined
  children?: ReactNode
}) {
  const inner = (
    <>
      {photo}
      <span className="min-w-0 flex-1 flex flex-col justify-center gap-1">
        <span className="flex items-baseline gap-2 min-w-0">
          <span className="min-w-0 flex-1 truncate text-sm font-semibold text-fg">
            <span className="font-bold text-identifier">{identifier || '—'}</span>{' '}
            {nameWithoutIdentifier(name, identifier)}
          </span>
          {price && <span className="shrink-0 text-sm font-semibold text-fg tabular-nums">${price}</span>}
        </span>
        <span className="block text-xs text-muted truncate">{status}</span>
        {(stockChip || chips) && (
          <span className="flex flex-wrap items-center gap-1.5 text-xs">
            {stockChip}
            {chips}
          </span>
        )}
      </span>
    </>
  )
  return (
    <li>
      <div className="flex items-stretch rounded-[20px] bg-raised md:bg-chip border border-hair">
        {onOpen ? (
          <button
            onClick={onOpen}
            className="flex-1 min-w-0 flex items-stretch gap-3 p-2.5 text-left rounded-[20px] active:bg-chip"
            aria-label={`Stock and price for ${identifier || name}`}
          >
            {inner}
          </button>
        ) : (
          <div className="flex-1 min-w-0 flex items-stretch gap-3 p-2.5">{inner}</div>
        )}
        {onDelete && (
          <button
            onClick={onDelete}
            className="text-ghost hover:text-bad w-11 flex items-center justify-center shrink-0"
            aria-label={deleteLabel}
          >
            <Icon name="trash" size={16} />
          </button>
        )}
      </div>
      {children && <div className="pt-1.5 pl-[5.25rem]">{children}</div>}
    </li>
  )
}

/** One of Studio's segmented tabs under the totals. */
function SegmentTab({
  label,
  count,
  on,
  onClick,
}: {
  label: string
  count: number
  on: boolean
  onClick: () => void
}) {
  return (
    <button
      onClick={onClick}
      aria-pressed={on}
      className={`flex-1 min-w-0 min-h-11 px-1.5 rounded-[12px] text-[13px] inline-flex items-center justify-center gap-1 transition-colors ${
        on ? 'bg-fg text-ink font-semibold' : 'text-muted hover:text-fg'
      }`}
    >
      <span className="truncate">{label}</span>
      <span className="shrink-0 tabular-nums">{count}</span>
    </button>
  )
}

/**
 * The state word on Studio's second line. The backend's own state, as the
 * Classic badge reads it; "In review" where Classic says Reviewing, as in the
 * design.
 */
function StateWord({ v }: { v: LiveVariant }) {
  const badge = variantBadge(v)
  return <span className={badge.cls}>{v.state === 'reviewing' ? 'In review' : badge.text}</span>
}

/** A cost with its currency, as the row shows it: S$9.50, US$12.00, CN¥49.40. */
function costLabel(cost: string, currency?: string | null): string {
  return `${COST_SYMBOL[costCurrencyOf(currency)]}${cost}`
}

/**
 * The cost for Studio's second line, or null when there is nothing to say.
 *
 * An amber "no cost" when the backend stores costs and none was typed, so a
 * missing cost is caught on the stream rather than in the purchase order.
 * Nothing for a variation added outside the app (it never had a cost box) or
 * from an older backend that does not send one.
 */
function costText(v: LiveVariant): ReactNode {
  if (v.external || v.cost === undefined) return null
  return v.cost ? costLabel(v.cost, v.cost_currency) : <span className="text-warn">no cost</span>
}

/** State · cost · who listed it, one muted line that truncates. */
function StatusLine({
  state,
  cost,
  who,
  external = false,
}: {
  state: ReactNode
  cost: ReactNode
  who: string
  external?: boolean
}) {
  const by = external ? 'added outside this app' : who
  return (
    <>
      {state}
      {cost && <> · {cost}</>}
      {by && <span className="text-ghost"> · {by}</span>}
    </>
  )
}

/**
 * What is left, as Studio's first chip: green while there is stock, amber at
 * the last one, red once sold out. Only for a variation with a figure to show
 * — one still in review has no stock for sale, and its state already says so.
 */
function StockChip({ v }: { v: LiveVariant }) {
  const n = v.stock_available
  if (n === null || (v.state !== 'live' && !v.external)) return null
  const chip = (text: string, cls: string) => (
    <span className={`rounded-[8px] px-2 h-6 inline-flex items-center whitespace-nowrap ${cls}`}>{text}</span>
  )
  if (n === 0) return chip(soldOut(v) ? 'Sold out' : '0 left', 'bg-bad-tint text-bad')
  const text = `${n} left${!v.external && showsOriginalTotal(v) ? ` of ${v.stock_total}` : ''}`
  return chip(text, n === 1 ? 'bg-warn-tint text-warn' : 'bg-ok-tint text-ok')
}

/**
 * The stock state as one short phrase that never wraps.
 *
 * Split out so both kinds of row read identically, and so the states a
 * variation can be in are visible in one place rather than spread across two
 * markups — which is how "Missing" and then "Failed" both ended up wrong
 * earlier in this build.
 */
function StockState({ v }: { v: LiveVariant }) {
  // One switch on one field. Every case the backend can report has a line
  // here, so a new state cannot fall through to a stock figure that does not
  // exist — which is how "SOLD OUT" ended up on variations that had never been
  // on sale.
  switch (v.state) {
    case 'removed':
      return <span className="text-faint shrink-0">Removed</span>
    case 'reviewing':
      // TikTok has it; nobody can buy it. Deliberately not a quantity: the
      // pending version carries one, and showing it invites counting on stock
      // that is not for sale.
      return <span className="text-warn/90 shrink-0">Reviewing</span>
    case 'pending':
      // In neither version, but TikTok issued an id when it was created. In
      // flight, not lost — and telling somebody to retry one that is merely
      // pending adds a second copy.
      return <span className="text-warn/90 shrink-0">Pending</span>
    case 'not_listed':
      return <span className="text-warn/90 shrink-0">Not shown yet</span>
  }
  if (soldOut(v)) {
    return <span className="text-bad font-semibold tracking-wide shrink-0">SOLD OUT</span>
  }
  return (
    <span className="text-fg2 shrink-0">
      {v.stock_available} left
      {showsOriginalTotal(v) && <span className="text-faint"> of {v.stock_total}</span>}
    </span>
  )
}

/**
 * Put a removed variation back, asking for the stock rather than assuming it.
 *
 * The recorded figure is what it was LISTED with, not what was left when it
 * was taken off. Those differ the moment anything sells, so restoring with the
 * original number would put units back on sale that were already bought — and
 * a livestream oversell is a refund and an apology, not a rounding error.
 *
 * So the number is shown, editable, and explained. Defaulting to it and saying
 * where it came from is honest; using it silently is not.
 */
function RestoreSheet({
  v,
  listingId,
  onClose,
  onDone,
}: {
  v: LiveVariant
  listingId: string | null
  onClose: () => void
  onDone: (note: string) => Promise<void>
}) {
  useDismiss(onClose)
  const [stock, setStock] = useState('1')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function run() {
    const want = Number(stock)
    if (!Number.isFinite(want) || want < 1) {
      setError('TikTok needs at least 1 in stock \u2014 there is no way to list a variation with none.')
      return
    }
    if (!listingId) return
    setBusy(true)
    setError('')
    try {
      const r = await api.restoreVariation(listingId, v.identifier, want)
      await onDone(
        `${r.identifier} is back on the listing with ${r.stock} in stock. ` +
          'It is a new variation, so TikTok reviews it again before anyone can buy it.',
      )
    } catch (e: unknown) {
      setError(e instanceof ApiError ? e.display : String(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="fixed inset-0 z-40 flex items-end sm:items-center justify-center">
      <div className="absolute inset-0 bg-scrim" onClick={busy ? undefined : onClose} />
      <div className="relative w-full sm:max-w-sm bg-surface border-t sm:border border-line rounded-t-2xl sm:rounded-2xl p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] space-y-3">
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1">
            <p className="text-xs font-mono text-identifier">{v.identifier}</p>
            <p className="text-sm text-fg truncate">
              {nameWithoutIdentifier(v.variant, v.identifier) || v.variant}
            </p>
            <p className="text-xs text-faint mt-0.5">${v.price}</p>
          </div>
          <button
            onClick={onClose}
            disabled={busy}
            className="min-h-11 min-w-11 -mr-1 -mt-1 inline-flex items-center justify-center text-muted disabled:opacity-40"
            aria-label="Close"
          >
            <Icon name="close" size={18} />
          </button>
        </div>
        <label className="block">
          <span className="block text-xs text-muted mb-1">How many to put back on sale</span>
          <input
            autoFocus
            inputMode="numeric"
            value={stock}
            onChange={(e) => {
              setStock(e.target.value)
              setError('')
            }}
            className="w-full bg-sunken border border-line rounded-lg px-3 py-2.5 text-base text-fg outline-none focus:border-accent"
          />
        </label>
        <p className="text-[11px] text-ghost">
          Not the number it was listed with — that one is from before anything sold, and using it
          would put units back on sale that are already gone.
        </p>
        {error && (
          <p className="text-xs text-bad bg-bad-tint border border-bad-line rounded-lg px-3 py-2">
            {error}
          </p>
        )}
        <div className="flex gap-2">
          <button
            onClick={onClose}
            className="flex-1 min-h-11 rounded-lg border border-line text-sm text-fg2"
          >
            Cancel
          </button>
          <button
            onClick={() => void run()}
            disabled={busy}
            className="flex-1 min-h-11 rounded-lg bg-accent hover:bg-accent-hover disabled:opacity-50 text-sm text-fg"
          >
            {busy ? 'Putting back\u2026' : `Put ${v.identifier} back`}
          </button>
        </div>
      </div>
    </div>
  )
}

/**
 * The status word for a variation, from the backend's own state.
 *
 * Shared by the two kinds of row so they cannot drift — which they did: a
 * draft row and a remote row had separate badge logic and disagreed about the
 * same variation.
 */
function variantBadge(v: LiveVariant): { text: string; cls: string } {
  switch (v.state) {
    case 'live':
      return { text: 'Live', cls: 'text-ok' }
    case 'reviewing':
      return { text: 'Reviewing', cls: 'text-warn' }
    case 'pending':
      return { text: 'Pending', cls: 'text-warn' }
    case 'removed':
      return { text: 'Removed', cls: 'text-faint' }
    default:
      return { text: 'Not on TikTok', cls: 'text-muted' }
  }
}

/**
 * The listing's totals, at a glance (Brien, 29 Nov: "total order and sales",
 * in Classic too). Summed from the same per-variation figures the rows show,
 * so the strip and the rows can never disagree. Sales in money only when the
 * backend sends each variation's net sales at the prices paid; never worked
 * out from today's price, which moves mid-stream.
 */
function ListingTotals({
  variants,
  removed,
}: {
  variants: LiveVariant[]
  removed?: ListingState['removed_totals']
}) {
  const totals = listingTotals(variants, removed)
  const studio = useSkin() === 'studio'
  if (!totals) return null
  const { sold, left, cancelled, unpaid, out, sales, count } = totals
  if (studio) {
    // Big numbers, read from across a table mid-stream (design canvas, 29 Nov).
    const big = (label: string, value: number, cls = 'text-fg') => (
      <div className="bg-raised md:bg-chip border border-line2 rounded-[18px] px-2.5 py-3 min-w-0">
        <p className="text-[11px] text-muted truncate">{label}</p>
        <p className={`mt-1 text-[22px] min-[400px]:text-[26px] font-bold tracking-tight tabular-nums leading-none ${cls}`}>
          {value}
        </p>
      </div>
    )
    return (
      <div className="pt-1 pb-2 md:px-3 space-y-2" aria-label="Listing totals">
        <div className="grid grid-cols-4 gap-2">
          {big('Sold', sold)}
          {big('Left', left)}
          {big('Cancelled', cancelled, cancelled > 0 ? 'text-(--studio-pink)' : 'text-fg')}
          {big('Unpaid', unpaid, unpaid > 0 ? 'text-warn' : 'text-fg')}
        </div>
        <p className="text-xs text-muted px-1">
          {sales !== null && (
            <span className="text-fg2">
              ${sales.toLocaleString('en-SG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} net sales ·{' '}
            </span>
          )}
          {count} variation{count === 1 ? '' : 's'}
          {out > 0 && ` · ${out} sold out`}
          {totals.includesRemoved && ' · incl. removed'}
        </p>
      </div>
    )
  }
  const tile = (label: string, value: number, cls = 'text-fg') => (
    <div className="bg-sunken border border-line2 rounded-lg px-2.5 py-1.5 min-w-0">
      <p className="text-[11px] text-muted truncate">{label}</p>
      <p className={`text-lg font-semibold tabular-nums leading-tight ${cls}`}>{value}</p>
    </div>
  )
  return (
    <div className="px-1 pb-2 space-y-1.5" aria-label="Listing totals">
      <div className="grid grid-cols-4 gap-1.5">
        {tile('Sold', sold)}
        {tile('Left', left)}
        {tile('Cancelled', cancelled, cancelled > 0 ? 'text-bad' : 'text-fg')}
        {tile('Unpaid', unpaid, unpaid > 0 ? 'text-warn' : 'text-fg')}
      </div>
      <p className="text-xs text-faint px-0.5">
        {sales !== null && <span className="text-fg2">${sales.toFixed(2)} net sales · </span>}
        {count} variation{count === 1 ? '' : 's'}
        {out > 0 && ` · ${out} sold out`}
        {totals.includesRemoved && ' · incl. removed'}
      </p>
    </div>
  )
}

/**
 * Studio's chip row, after the stock chip: each figure its own chip, so sold,
 * cancelled and unpaid read at a glance (Brien, 29 Nov: "i like the bottom row
 * part"). Same figures as `variantMeta`; the cost and who listed it moved up
 * to the status line. Sold shows at 0 too, as in the design: "0 sold" is an
 * answer, where a missing chip reads as not knowing.
 */
function MetaChips({ v }: { v: LiveVariant }) {
  const chip = (text: string, cls: string) => (
    <span key={text} className={`rounded-[8px] px-2 h-6 inline-flex items-center whitespace-nowrap ${cls}`}>{text}</span>
  )
  const out: ReactNode[] = []
  if (v.sold !== null) out.push(chip(`${v.sold} sold`, 'bg-chip2 text-fg2'))
  if (v.cancelled !== null && v.cancelled > 0) {
    out.push(chip(`${v.cancelled} cancelled`, 'bg-(--studio-pink-tint) text-(--studio-pink)'))
  }
  // An order nobody has paid for yet is not a cancellation; amber, not pink.
  if (v.unpaid != null && v.unpaid > 0) out.push(chip(`${v.unpaid} unpaid`, 'bg-warn-tint text-warn'))
  if (v.refunded !== null && v.refunded > 0) out.push(chip(`${v.refunded} refunded`, 'bg-chip text-muted'))
  if (v.held !== null && v.held > 0) out.push(chip(`${v.held} unconfirmed`, 'bg-warn-tint text-warn'))
  if (v.at_risk !== null && v.at_risk > 0) out.push(chip(`${v.at_risk} returning`, 'bg-chip text-muted'))
  return <>{out}</>
}

/** Sold, cancelled and who listed it, as one line that truncates. */
function variantMeta(v: LiveVariant): string {
  const bits: string[] = []
  if (v.sold !== null && v.sold > 0) bits.push(`${v.sold} sold`)
  // Each shown on its own, never netted into the sold figure. A factory asking
  // "why is this less than we called out" deserves the breakdown, and a single
  // number that has had deductions folded into it silently is unexplainable.
  if (v.refunded !== null && v.refunded > 0) bits.push(`${v.refunded} refunded`)
  if (v.at_risk !== null && v.at_risk > 0) bits.push(`${v.at_risk} returning`)
  if (v.held !== null && v.held > 0) bits.push(`${v.held} unconfirmed`)
  // An order nobody has paid for yet is not a cancellation. It read as one,
  // so a sale placed a moment ago showed on the row as "1 cancelled".
  if (v.unpaid != null && v.unpaid > 0) bits.push(`${v.unpaid} awaiting payment`)
  if (v.cancelled !== null && v.cancelled > 0) bits.push(`${v.cancelled} cancelled`)
  if (v.external) bits.push('added outside this app')
  else if (v.created_by) bits.push(v.created_by)
  return bits.length ? `· ${bits.join(' · ')}` : ''
}

function StatusBadge({ draft, live }: { draft: QueuedDraft; live: LiveVariant | null }) {
  /**
   * Once the backend knows about it, the backend's word is the badge.
   *
   * This used to decide Live from two things this screen could see: that the
   * variation was in the read, and that the PRODUCT's review state was
   * ACTIVATE. Both can be true while the variation itself is still pending —
   * a product stays ACTIVATE while an edit adding a variation to it goes
   * through review — which is how a variation nobody could buy was badged
   * Live during Brien's 15 Sep broadcast.
   *
   * `variantBadge` reads the backend's own state, decided from the version
   * TikTok actually serves to buyers, and is shared with the remote row so the
   * two kinds of row cannot disagree about the same variation.
   */
  if (draft.status === 'pushed') {
    if (live) {
      const badge = variantBadge(live)
      return <span className={`text-[12px] ${badge.cls}`}>{badge.text}</span>
    }
    // Pushed, and the backend has not covered it in a read yet. Accepted, not
    // yet confirmed — and not claimed as anything stronger.
    return (
      <span className="text-[12px] text-muted" title="Accepted; waiting for the next check">
        Sent
      </span>
    )
  }
  if (draft.status === 'uploading') return <span className="text-[12px] text-info">…</span>
  if (draft.status === 'failed') {
    // Still inside its automatic attempts: the queue will push it again by
    // itself (or find it already landed). "Failed" here sent someone to
    // Seller Center for a SKU that was minutes from sorting itself out.
    if (!isStuck(draft)) {
      return (
        <span className="text-[12px] text-warn" title={`attempt ${draft.attempts} of ${MAX_AUTO_ATTEMPTS}; will retry`}>
          Retrying
        </span>
      )
    }
    return (
      <span
        className="text-[12px] text-bad"
        title={
          draft.retryAfter === PARKED
            ? 'TikTok will refuse this again unchanged, so it was not retried'
            : `${draft.attempts} attempts`
        }
      >
        Failed
      </span>
    )
  }
  return <span className="text-[12px] text-faint">Queued</span>
}

/**
 * Push the SKU that was parked when its listing filled up, into a new
 * continuation listing.
 *
 * Deliberately a separate, explicit action rather than an automatic fallback:
 * it creates a product in the live shop, and the operator should know a second
 * listing now exists for the same factory run.
 */
export async function startContinuationListing(
  draft: QueuedDraft,
  streamId: string,
  /** The continuation's id when it already exists (`continuationTarget`). */
  listingId: string | null = null,
): Promise<void> {
  await updateDraft(draft.draft_id, {
    // A new stream key, shared by everything moving across, because these
    // drafts now belong to the continuation listing rather than the full one.
    // Clearing listing_id is what makes the first of them create it; an
    // existing continuation's id makes them variations of it instead.
    stream_id: streamId,
    listing_id: listingId,
    // Remembered so the server can read the full listing's own title and
    // derive the continuation's from it — nobody names a product mid-stream.
    continues_from: draft.listing_id,
    status: 'queued',
    error: null,
    attempts: 0,
    retryAfter: 0,
  })
}
