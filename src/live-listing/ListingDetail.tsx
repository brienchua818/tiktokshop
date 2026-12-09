import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api, retryRead, type ListingFactory, type ListingState, type VariantStyle } from '../lib/api'
import { activePrefixFrom, formatIdentifier, nextIdentifier, parseIdentifier, pickNext } from '../lib/identifiers'
import {
  validateVariantName,
  validateCost,
  validatePrice,
  validateStock,
  validateWeight,
  variantValueName,
  buyerSeesNote,
  cleanPrefix,
  DEFAULT_WEIGHT_KG,
  DEFAULT_DIMENSIONS,
  VALUE_NAME_PROVEN,
  PREFIX_MAX,
  type CostCurrency,
} from '../lib/tiktok-rules'
import { toBase64 } from '../lib/bytes'
import { allDrafts, enqueue, isStuck, removeDraft } from '../offline/queue'
import type { QueuedDraft } from '../offline/queue'
import type { Draft, Listing, Shop } from '../types'
import PhotoBlock, { ActionButton } from './PhotoBlock'
import VoiceCapture from './VoiceCapture'
import CostField, {
  MixedCurrencyNote,
  otherCostCurrencies,
  useCost,
  useCostCurrenciesFromRead,
  useCostSupported,
  useOfferedCostCurrencies,
} from './CostField'
import { useIdentifierClaim } from './useIdentifierClaim'
import { useOnlineStatus } from '../hooks/useOnlineStatus'
import { rememberLiveListing } from '../live-sales/liveListing'
import { lastLimits, rememberLimits, statedLimits } from '../lib/shopLimits'
import { useSkin } from '../lib/skin'
import type { EarlierName } from '../wordpad/WordPad'
import { stripIdentifier } from '../wordpad/identifier'
import { WORDPAD_ON } from '../wordpad/flag'
import DraftQueue from './DraftQueue'
import { showsOriginalTotal } from './reconcile'
import { onQueueChange as onSenderChange } from '../offline/runner'
import BarSpacer from '../ui/BarSpacer'
import BulkAdd, { type BulkDetails } from './BulkAdd'
import Icon from '../ui/Icon'
import { useDismiss } from '../ui/useDismiss'
import { offerRepeat, previousName, REPEAT_PAD, RepeatNameButton, type SavedName } from './RepeatName'
import {
  costHint,
  detailsOf,
  fillPad,
  roomForFigure,
  useBoxWidth,
  offerCostFill,
  offerFill,
  PrevFillButton,
  previousDetails,
  type PrevDetails,
} from './PrevFill'
import FactoryChip from '../factory/FactoryChip'
import { TripPill, useActiveTrip } from '../factory/ActiveTrip'

/**
 * Build SKUs against one factory stream.
 *
 * This is the screen used one-handed, standing in a factory, while a
 * livestream runs. Everything here is arranged around that: the identifier is
 * allocated for you, the photo and voice do the typing, and nothing is lost if
 * the connection drops.
 */
export default function ListingDetail({
  shop,
  listing,
  onBack,
  onQueueChange,
}: {
  shop: Shop
  listing: Listing
  onBack: () => void
  onQueueChange: () => void
}) {
  // The operator's choice, and authoritative once made. Seeded from the work
  // already in play so that leaving a stream and coming back does not reset a
  // deliberately chosen prefix and orphan the series in progress.
  const [prefix, setPrefix] = useState('A')
  const [prefixSeeded, setPrefixSeeded] = useState(false)
  const [listedSkus, setListedSkus] = useState<string[]>([])
  /** The listed-SKU read answered, so an empty `listedSkus` is a fact, not a failure. */
  const [listedKnown, setListedKnown] = useState(false)
  const [drafts, setDrafts] = useState<QueuedDraft[]>([])
  const [editingPrefix, setEditingPrefix] = useState(false)
  const studio = useSkin() === 'studio'
  const [bulkOpen, setBulkOpen] = useState(false)
  /**
   * Bulk Add's shared details, kept here because the sheet unmounts it on
   * close. In India the next batch is the same piece in more designs, so the
   * name, price, stock and cost carry over (29 Nov).
   */
  const [bulkDefaults, setBulkDefaults] = useState<BulkDetails | undefined>(undefined)
  /** Whether Bulk Add is saving, and how many photos it holds, for closing it. */
  const [bulkState, setBulkState] = useState({ busy: false, photos: 0 })
  /**
   * What the queue learned from its last look at TikTok.
   *
   * Lifted here so the listing bar can show the review state and the real
   * variation count — the two facts that used to be a banner inside the queue
   * and a number nobody could see until they scrolled to it.
   */
  const [live, setLive] = useState<ListingState | null>(null)
  /**
   * The listing as TikTok names it now.
   *
   * The name the app saved when the listing was added is a copy; TikTok's
   * product read, which this screen makes anyway, is the original. A rename in
   * Seller Center shows here as soon as the screen has read the product, and
   * the backend saves it so the list shows it too.
   */
  const current = useMemo(
    () => (live?.title && live.title !== listing.product_name ? { ...listing, product_name: live.title } : listing),
    [listing, live?.title],
  )
  const listingName = current.product_name ?? shop.brand
  const [allowance, setAllowance] = useState<{
    used: number | null
    cap: number
    remaining: number | null
  } | null>(null)

  const refreshDrafts = useCallback(async () => {
    const all = await allDrafts().catch(() => [] as QueuedDraft[])
    setDrafts(all.filter((d) => d.listing_id === listing.listing_id))
    onQueueChange()
  }, [listing.listing_id, onQueueChange])

  useEffect(() => {
    void refreshDrafts()
  }, [refreshDrafts])

  // The sender runs in the background now, so this screen hears about each
  // push from it rather than from a loop of its own.
  useEffect(() => onSenderChange(() => void refreshDrafts()), [refreshDrafts])

  // Variations already live on TikTok. Needed so the counter continues the
  // sequence instead of restarting at A1 on a fresh device.
  //
  // Retried like the other reads the screen opens on: one timeout on weak 4G
  // used to leave this empty, the prefix unseeded, and the form offering A1 on
  // a BRI listing (audit, 29 Nov).
  useEffect(() => {
    let alive = true
    setListedKnown(false)
    retryRead(() => api.listedSkus(shop.shop_id, listing.listing_id))
      .then((rows) => {
        if (!alive) return
        setListedSkus(rows.map((r) => r.seller_sku ?? r.title ?? ''))
        setListedKnown(true)
      })
      .catch(() => alive && setListedSkus([]))
    return () => {
      alive = false
    }
  }, [shop.shop_id, listing.listing_id])

  useEffect(() => {
    api
      .listingAllowance(shop.shop_id)
      .then(setAllowance)
      .catch(() => setAllowance(null))
  }, [shop.shop_id])

  const draftIdentifiers = useMemo(() => drafts.map((d) => d.identifier), [drafts])

  // Seed the prefix once, from whatever is already in play. Only once: after
  // that the input is the operator's and must not be overwritten by data
  // arriving late, which would silently change the prefix under their hands.
  //
  // The live read counts too. Drafts are deleted once the backend takes them,
  // so on a reopened listing the drafts are usually empty, and when the
  // listed-SKU read also failed the prefix stayed 'A' on a BRI listing even
  // after the live read had answered with BRI1-BRI40 (audit, 29 Nov). With
  // nothing in play, the prefix counts as seeded only once a read has said
  // the listing really is empty.
  const liveIdentifiers = useMemo(() => (live?.variants ?? []).map((v) => v.identifier), [live])
  useEffect(() => {
    if (prefixSeeded) return
    const listed = [...listedSkus, ...liveIdentifiers]
    if (listed.length === 0 && draftIdentifiers.length === 0) {
      if (listedKnown || live) setPrefixSeeded(true)
      return
    }
    setPrefix(activePrefixFrom(listed, draftIdentifiers))
    setPrefixSeeded(true)
  }, [prefixSeeded, listedSkus, liveIdentifiers, draftIdentifiers, listedKnown, live])

  /**
   * The next identifier, claimed from the backend rather than guessed here.
   *
   * Two phones on one listing each worked this out from what THEY could see,
   * so both showed B75 and both operators said "B75" on air. TikTok would have
   * accepted both and the purchase order would have merged two products into
   * one row. The backend now hands out the number under the same lock every
   * write takes, so no two phones can be given the same one.
   *
   * The local calculation stays as the fallback. With no signal there is no
   * other phone to collide with until the queue drains, and blocking somebody
   * from adding a SKU because the network is down would be a worse failure
   * than a gap in the numbering.
   */
  /**
   * Everything already taken, from every source that knows.
   *
   * `listedSkus` is fetched once when the screen opens, so on its own it goes
   * stale the moment anybody lists anything. That was survivable while this
   * phone also kept a draft for every SKU it had ever pushed — but those
   * drafts are now handed to the backend and deleted, so the local list
   * shrinks as the listing grows. Without the live variations in here, the
   * fallback would start handing out numbers that are already on TikTok.
   *
   * The backend's reservation is still what is used when it answers. This is
   * what happens when it does not.
   */
  const takenIdentifiers = useMemo(
    () => [...listedSkus, ...draftIdentifiers, ...(live?.variants ?? []).map((v) => v.identifier)],
    [listedSkus, draftIdentifiers, live],
  )
  const local = useMemo(
    () => nextIdentifier(takenIdentifiers, [], prefix),
    [takenIdentifiers, prefix],
  )
  // The higher of the two, never just the claim. A claim made before this
  // phone numbered a SKU on its own (no signal) can be lower than a number
  // this phone has already used, and using it would hand out that number
  // twice (audit, 29 Nov).
  // The header's LIVE pill counts the room this listing sells in, so it is
  // told which listing this phone has open (29 Nov).
  useEffect(() => {
    if (listing.listing_id) rememberLiveListing(shop.shop_id, listing.listing_id)
  }, [shop.shop_id, listing.listing_id])
  const { claimed, claim, pending: claimPending } = useIdentifierClaim(listing.listing_id, prefix, local.seq)
  const next = pickNext(claimed, local)
  // A read says so; until one comes back, what the last one said.
  const costSupported = useCostSupported(live ? live.cost_supported === true : undefined)
  // Which currencies it takes: CNY only once the backend says so (9 Dec).
  useCostCurrenciesFromRead(live ? (live.cost_currencies ?? []) : undefined)

  // One claim per listing and prefix, and a fresh one after each SKU is saved.
  // Not before the prefix is seeded: a claim for the default 'A' on a BRI
  // listing took the backend's lock to hand out a number in the wrong series
  // (audit, 29 Nov).
  useEffect(() => {
    if (prefixSeeded) void claim()
  }, [claim, prefixSeeded])

  /**
   * This listing's variations by name, oldest first, for the word pad's
   * "Same as" and its suggestions (Studio only). This phone's drafts first,
   * then what the backend recorded; removed ones are left out.
   */
  const earlierNames = useMemo((): EarlierName[] => {
    const rows: { identifier: string; name: string; at: number; seq: number }[] = []
    const seen = new Set<string>()
    const add = (identifier: string, name: string, createdAt: string) => {
      const key = identifier.trim().toUpperCase()
      if (!key || !name || seen.has(key)) return
      seen.add(key)
      rows.push({ identifier, name, at: Date.parse(createdAt) || 0, seq: parseIdentifier(identifier)?.seq ?? 0 })
    }
    for (const d of drafts) add(d.identifier, (d.variant_name ?? '').trim(), d.created_at)
    for (const v of live?.variants ?? []) {
      if (!v.removed) add(v.identifier, stripIdentifier(v.variant, v.identifier), v.created_at)
    }
    rows.sort((a, b) => a.at - b.at || a.seq - b.seq)
    return rows.map(({ identifier, name }) => ({ identifier, name }))
  }, [drafts, live])
  /**
   * This listing's variations' price, stock and cost, oldest first, for the
   * forms' "use previous" buttons (Brien, 9 Dec). Ordered as earlierNames.
   *
   * For a variation that is both this phone's (pushed) draft and a live row,
   * the live row's price and cost win: Edit cost and the Stock sheet change
   * the live row only, and a corrected figure must not be undone by copying
   * the draft's old one onto the next variant (review, 9 Dec). Stock is the
   * live row's total (available plus sold) only when TikTok has said one
   * above 0, as showsOriginalTotal; else the draft's, else none, so the
   * button never offers a stock the form refuses (STOCK_MIN 1).
   */
  const earlierDetails = useMemo((): PrevDetails[] => {
    const rows = new Map<string, { d: PrevDetails; at: number; seq: number }>()
    const add = (d: PrevDetails, createdAt: string) => {
      const key = d.identifier.trim().toUpperCase()
      if (!key || rows.has(key)) return
      rows.set(key, { d, at: Date.parse(createdAt) || 0, seq: parseIdentifier(d.identifier)?.seq ?? 0 })
    }
    for (const d of drafts) add(detailsOf(d), d.created_at)
    for (const v of live?.variants ?? []) {
      if (v.removed) continue
      const fromLive = detailsOf({ ...v, stock: showsOriginalTotal(v) ? v.stock_total : null })
      const row = rows.get(v.identifier.trim().toUpperCase())
      if (row) {
        row.d = {
          ...fromLive,
          identifier: row.d.identifier,
          price: fromLive.price || row.d.price,
          stock: fromLive.stock || row.d.stock,
          // A backend that keeps no cost says none: the draft's stands.
          ...(fromLive.cost ? {} : { cost: row.d.cost, currency: row.d.currency }),
        }
      } else add(fromLive, v.created_at)
    }
    return [...rows.values()].sort((a, b) => a.at - b.at || a.seq - b.seq).map((r) => r.d)
  }, [drafts, live])
  /**
   * The currencies this listing's costs are in, most common first, for the
   * forms' mixed-currency warning (Brien, 10 Dec). Listed variations as the
   * backend has them, and drafts not yet sent.
   */
  const costCurrenciesHere = useMemo(
    () => otherCostCurrencies([...drafts, ...(live?.variants ?? []).filter((v) => !v.removed)]),
    [drafts, live],
  )

  const productStatus = live?.product_status ?? null
  const onTikTok = live?.variations_on_tiktok ?? null
  // This listing's caps, as the backend states them (150 / 80 tried, or what
  // TikTok taught it). Never assumed: an older backend states no name length
  // and clips at 50, and before the first read (or offline) nothing is stated,
  // so the last figures this phone was told stand in, else the PROVEN 100 / 50
  // (shopLimits.ts). The note can then only over-warn, never miss a clip.
  const { maxSkus, nameMax } = live
    ? statedLimits(live)
    : lastLimits(shop.shop_id, listing.listing_id)
  useEffect(() => {
    if (live) rememberLimits(shop.shop_id, listing.listing_id, statedLimits(live))
  }, [live, shop.shop_id, listing.listing_id])
  // Room on this listing, counted as the bar counts it plus what is still
  // waiting to go. Only for Bulk Add's warning: a batch past it is not
  // refused, its overflow moves to a continuation listing.
  const roomLeft =
    maxSkus -
    (onTikTok === null
      ? drafts.length
      : // Stuck drafts are not counted: they will not take a slot unless retried.
        onTikTok + drafts.filter((d) => d.status !== 'pushed' && !isStuck(d)).length)

  /**
   * Closing Bulk Add, from the X, the scrim or Escape.
   *
   * Not while it saves: unmounting mid-run would leave the batch half queued
   * with nothing on screen saying so. And not silently with photos picked:
   * forty photos are ten minutes of shooting, and the scrim is easy to brush.
   */
  const closeBulk = () => {
    if (bulkState.busy) return
    const n = bulkState.photos
    if (n > 0 && !window.confirm(`Discard ${n} photo${n === 1 ? '' : 's'}?`)) return
    setBulkState({ busy: false, photos: 0 })
    setBulkOpen(false)
  }

  return (
    // Studio on a landscape iPad fits this screen to the viewport, each column
    // scrolling inside itself (iPad design, 30 Nov). The hooks are for the
    // "Studio iPad" section at the end of index.css; Classic gets none, so
    // its markup is exactly as before.
    <div className={studio ? 'listing-detail space-y-2.5' : 'space-y-2.5'}>
      {/*
        The listing, in one 44 px row: back, title, count, review state.

        It replaces a 56 px header (id above name) plus the queue's separate
        review banner, which said the same thing 400 px further down. The
        pill IS the review state — "Live" only when TikTok has approved the
        product, "Reviewing" while it has not.
      */}
      <div className="flex items-center gap-2 h-11">
        <button
          onClick={onBack}
          className="min-h-11 min-w-11 -ml-2 inline-flex items-center justify-center text-muted"
          aria-label="Back to listings"
        >
          <Icon name="chevron-right" size={20} className="rotate-180" />
        </button>
        <span className="text-sm font-semibold text-fg truncate min-w-0 flex-1">
          {listingName}
        </span>
        <span className="text-xs text-muted shrink-0 whitespace-nowrap">
          {onTikTok === null ? `${drafts.length}` : `${onTikTok}`}/{maxSkus}
        </span>
        <ListingPill status={productStatus} />
      </div>

      {/* Its factory (factory trips, 9 Dec), once the backend has locks. */}
      <ListingFactoryLine listingId={listing.listing_id} title={listingName} />

      {/* The daily cap is surfaced before it bites. New shops are limited to
          100 uploads a day, which a 200-SKU stream would hit at item 101.
          Only warned on a number we actually know: without server-side push
          tracking the figure is null, and inventing a confident one would be
          worse than showing none — it would be trusted. */}
      {allowance && allowance.remaining !== null && allowance.remaining <= 25 && (
        <p
          className={`text-xs rounded-lg px-3 py-2 border ${
            allowance.remaining === 0
              ? 'bg-bad-tint border-bad-line text-bad'
              : 'bg-warn-tint border-warn-line text-warn'
          }`}
        >
          {allowance.remaining === 0
            ? `${shop.brand} has used its ${allowance.cap} product uploads for today. Further pushes will be rejected until midnight Singapore time.`
            : `${allowance.remaining} of ${shop.brand}'s ${allowance.cap} daily product uploads left.`}
        </p>
      )}

      {/* One column on a phone, two on an iPad. See `.listing-columns` in
          index.css — the breakpoint is on width AND height, because a
          landscape phone is wide enough for two columns and nowhere near tall
          enough to use them.

          Not decoration. On a phone the queue sits below the form and you
          scroll to it; on an iPad there is horizontal room going spare, and
          putting the queue beside the form means watching SKUs land while
          adding the next one. During a stream that is the difference between
          noticing a rejection immediately and finding six at the end. */}
      <div className="listing-columns">
        <div className={studio ? 'listing-form min-w-0' : 'min-w-0'}>
          <SkuForm
            shop={shop}
            listing={current}
            identifier={formatIdentifier(next.prefix, next.seq)}
            reserving={claimPending}
            prefix={next.prefix}
            onEditPrefix={() => setEditingPrefix(true)}
            onBulkAdd={() => setBulkOpen(true)}
            costSupported={costSupported}
            costCurrenciesHere={costCurrenciesHere}
            earlier={earlierNames}
            earlierDetails={earlierDetails}
            nameMax={nameMax}
            // The claim is not awaited. It is one Apps Script round trip (up
            // to 30 s on weak 4G), and holding the form on 'Listing…' for it
            // meant the next item's photo and fields, entered meanwhile, were
            // wiped when it answered (audit, 29 Nov). The draft is already
            // saved; the number catches up on its own.
            onSaved={async () => {
              await refreshDrafts()
              void claim(next.seq + 1)
            }}
          />
        </div>

        <div className="listing-queue min-w-0">
          <DraftQueue
            drafts={drafts}
            listingId={listing.listing_id}
            onChanged={refreshDrafts}
            onLive={setLive}
            onDelete={async (id) => {
              await removeDraft(id)
              await refreshDrafts()
            }}
          />
        </div>
      </div>

      {editingPrefix && (
        <PrefixSheet
          prefix={prefix}
          nextIdentifier={formatIdentifier(next.prefix, next.seq)}
          onPrefix={(p) => {
            // Typed by the operator: late data must not re-seed over it.
            setPrefix(p)
            setPrefixSeeded(true)
          }}
          onClose={() => setEditingPrefix(false)}
        />
      )}

      {bulkOpen && (
        <Sheet title="Bulk add" onClose={closeBulk} closeDisabled={bulkState.busy}>
          <BulkAdd
            embedded
            shop={shop}
            listing={current}
            startIdentifier={formatIdentifier(next.prefix, next.seq)}
            costSupported={costSupported}
            costCurrenciesHere={costCurrenciesHere}
            initial={bulkDefaults}
            onDetailsChange={setBulkDefaults}
            roomLeft={roomLeft}
            nameMax={nameMax}
            heldSeq={claimed && claimed.prefix === next.prefix ? claimed.seq : undefined}
            onStateChange={setBulkState}
            earlier={earlierNames}
            previous={previousDetails(null, earlierDetails)}
            onSaved={async (count, renumbered, { partial }) => {
              await refreshDrafts()
              // Not awaited, for the same reason as the single form's.
              void claim(next.seq + Math.max(1, count))
              // Renumbered batches stay open so the new numbers are read, and
              // a partial one so the photos left over can be listed again.
              if (!renumbered && !partial) {
                setBulkState({ busy: false, photos: 0 })
                setBulkOpen(false)
              }
            }}
          />
        </Sheet>
      )}

      {/* Clears the fixed List bar this screen adds. */}
      <BarSpacer />
    </div>
  )
}

/**
 * The listing's factory under its title: the chip the Orders screen shows,
 * read once when the listing opens. Silent on any failure and on a backend
 * without factory locks — listing must never wait on it.
 */
function ListingFactoryLine({ listingId, title }: { listingId: string; title: string }) {
  const [info, setInfo] = useState<ListingFactory | null>(null)
  // The trip whose letters a new "(A)" is read through: seen before anything locks.
  const trip = useActiveTrip()
  useEffect(() => {
    let live = true
    if (!listingId || typeof api.listingFactories !== 'function') return
    api
      .listingFactories({ listing_ids: [listingId] })
      .then((r) => {
        if (live && r && r.source === 'truth' && r.listings?.[0]) setInfo(r.listings[0])
      })
      .catch(() => {
        /* no chip: the listing works the same */
      })
    return () => {
      live = false
    }
  }, [listingId])
  if (!info && !trip.known) return null
  return (
    <div className="flex flex-wrap items-center gap-x-2 -mt-2 min-w-0" data-listing-factory-row>
      {info && (
        <span className="flex items-center gap-2 min-w-0 max-w-full">
          <span className="text-xs text-muted shrink-0">Factory</span>
          <FactoryChip listingId={listingId} info={info} title={title} onChanged={setInfo} />
        </span>
      )}
      <TripPill className={info ? '' : 'my-1'} />
    </div>
  )
}

/**
 * TikTok's review state for the whole product, as three words.
 *
 * This was a three-line banner inside the queue. It says one thing — is this
 * buyable — so it is one pill, in the listing bar, where the count it belongs
 * with already is.
 */
function ListingPill({ status }: { status: string | null }) {
  if (status === null) {
    return <span className="text-xs text-ghost shrink-0">—</span>
  }
  const known: Record<string, { label: string; cls: string }> = {
    ACTIVATE: { label: 'Live', cls: 'bg-ok-tint text-ok' },
    PENDING: { label: 'Reviewing', cls: 'bg-warn-tint text-warn' },
    FAILED: { label: 'Rejected', cls: 'bg-bad-tint text-bad' },
    FREEZE: { label: 'Frozen', cls: 'bg-bad-tint text-bad' },
    DEACTIVATED: { label: 'Off', cls: 'bg-chip text-muted' },
    DRAFT: { label: 'Draft', cls: 'bg-chip text-muted' },
  }
  // An unrecognised status is shown verbatim rather than mapped to "unknown":
  // TikTok adding a state must not make the app lie about it.
  const shown = known[status] ?? { label: status, cls: 'bg-chip text-muted' }
  return (
    <span
      className={`shrink-0 inline-flex items-center h-6 px-2 rounded-md text-xs font-semibold ${shown.cls}`}
    >
      {shown.label}
    </span>
  )
}

/**
 * The prefix editor, on demand.
 *
 * A 130 px card carried this permanently, for a value that is set once at the
 * start of a factory run and then never touched. Now the identifier in the
 * card header opens it.
 */
function PrefixSheet({
  prefix,
  nextIdentifier: next,
  onPrefix,
  onClose,
}: {
  prefix: string
  nextIdentifier: string
  onPrefix: (value: string) => void
  onClose: () => void
}) {
  return (
    <Sheet title="SKU prefix" onClose={onClose}>
      <div className="space-y-3">
        <div className="flex items-end gap-3">
          <div className="flex flex-col gap-1">
            <label htmlFor="prefix" className="text-xs text-muted">
              Prefix
            </label>
            <input
              id="prefix"
              value={prefix}
              onChange={(e) => onPrefix(cleanPrefix(e.target.value))}
              // maxLength as well as the slice in cleanPrefix: the attribute
              // stops the keystroke, which means no cursor jump, and the slice
              // catches a paste or an autofill that bypasses it.
              maxLength={PREFIX_MAX}
              // The value is upper-cased on every keystroke, so the on-screen
              // keyboard should offer capitals to match.
              autoCapitalize="characters"
              autoCorrect="off"
              autoComplete="off"
              spellCheck={false}
              autoFocus
              className="w-28 bg-sunken border border-line rounded-lg px-3 h-11 text-sm text-fg font-mono uppercase tracking-widest outline-none focus:border-accent"
            />
          </div>
          <div className="flex flex-col gap-1">
            <span className="text-xs text-muted">Next SKU</span>
            {/* Derived, not typed. The old app let you set the next number by
                hand, which is one more thing to get wrong mid-stream. */}
            <p className="font-mono text-xl text-identifier leading-none h-11 flex items-center">
              {next}
            </p>
          </div>
        </div>
        <p className="text-xs text-faint">
          Up to {PREFIX_MAX} letters, capitals. The number continues from what is already
          listed and queued, so it cannot repeat.
        </p>
        <button
          onClick={onClose}
          className="w-full min-h-11 rounded-xl bg-accent hover:bg-accent-hover text-sm font-semibold text-white"
        >
          Done
        </button>
      </div>
    </Sheet>
  )
}

/**
 * A bottom sheet.
 *
 * Bottom rather than centred: it opens next to the thumb that asked for it,
 * and the scrim gives a second way out — tapping away — for someone holding a
 * product in the other hand.
 */
function Sheet({
  title,
  onClose,
  closeDisabled = false,
  children,
}: {
  title: string
  onClose: () => void
  /** Work in progress that closing would cut short. Escape is ignored by `onClose` itself. */
  closeDisabled?: boolean
  children: React.ReactNode
}) {
  useDismiss(onClose)
  return (
    <div className="fixed inset-0 z-40 flex items-end sm:items-center justify-center">
      <button className="absolute inset-0 bg-scrim" onClick={onClose} disabled={closeDisabled} aria-label="Close" />
      <div className="relative w-full sm:max-w-md max-h-[85dvh] overflow-y-auto bg-surface border-t sm:border border-line rounded-t-2xl sm:rounded-2xl p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
        <div className="flex items-center gap-2 mb-2.5">
          <h2 className="text-sm font-semibold text-fg flex-1">{title}</h2>
          <button
            onClick={onClose}
            disabled={closeDisabled}
            className="min-h-11 min-w-11 -mr-1 inline-flex items-center justify-center text-muted disabled:opacity-40"
            aria-label="Close"
          >
            <Icon name="close" size={20} />
          </button>
        </div>
        {children}
      </div>
    </div>
  )
}

/**
 * The word pad's code is a chunk of its own, imported only for Studio:
 * Classic (the default, and Sheerah's) never asks for it or runs it on the
 * way to the screen. (The service worker still precaches every chunk at
 * install, the pad's too, so it is on every phone for offline use; that is
 * a background download, not work on the way to the screen.) Studio asks
 * for it as soon as the listing opens, so it is normally there before
 * the field is reached; until then the field is the plain input, bound to
 * the same state, so nothing typed is lost when the pad's version arrives.
 */
const loadWordPad = () => import('../wordpad/WordPad')
const WordPadField = lazy(loadWordPad)
/**
 * Studio's snapper and the word list it snaps to, loaded with the pad: voice
 * and AI name answers are put into the team's words and format before they
 * land in the field. Classic never imports or runs them and is unchanged
 * (precached like every chunk, as above).
 */
const loadSnap = () => Promise.all([import('../wordpad/snap'), import('../wordpad/store')])

function SkuForm({
  shop,
  listing,
  identifier,
  reserving = false,
  prefix,
  onEditPrefix,
  onBulkAdd,
  onSaved,
  costSupported,
  costCurrenciesHere = [],
  earlier,
  earlierDetails = [],
  nameMax = VALUE_NAME_PROVEN,
}: {
  shop: Shop
  listing: Listing
  identifier: string
  /** This shop's value-name length (listingState.value_name_max). */
  nameMax?: number
  /** The backend has not yet confirmed this number for this phone; List waits. */
  reserving?: boolean
  prefix: string
  /** The backend says it stores costs. Without it, no cost box. */
  costSupported: boolean
  /** The currencies this listing's other costs are in, most common first (mixed-currency warning). */
  costCurrenciesHere?: readonly CostCurrency[]
  /** Opens the prefix editor. The identifier in the header is the trigger. */
  onEditPrefix: () => void
  /** Opens bulk add. A link in the header, not a card of its own. */
  onBulkAdd: () => void
  onSaved: () => Promise<void>
  /** This listing's variations by name, for the word pad (Studio only). */
  earlier: readonly EarlierName[]
  /** This listing's variations' price, stock and cost, oldest first, for "use previous". */
  earlierDetails?: readonly PrevDetails[]
}) {
  const [photo, setPhoto] = useState<Blob | null>(null)
  const [photoUrl, setPhotoUrl] = useState<string | null>(null)
  // No product-name field, deliberately. A stream is ONE TikTok product and
  // every SKU is a variation of it, so the product title belongs to the
  // listing and is set once — asking for it per SKU invited 200 slightly
  // different titles for one factory run.
  const [variant, setVariant] = useState('')
  /** The field as it is now, for an answer that comes back after a wait. */
  const variantNow = useRef(variant)
  variantNow.current = variant
  /** The Variant name box, for the in-box "Same" button to refocus. */
  const nameInput = useRef<HTMLInputElement | null>(null)
  /**
   * The last variation saved from this form, for "Same" (Brien, 6 Dec). Kept
   * with its listing so another listing never offers this one's name.
   */
  const [lastSaved, setLastSaved] = useState<(SavedName & { listingId: string }) | null>(null)
  const repeatName = previousName(lastSaved?.listingId === listing.listing_id ? lastSaved : null, earlier)
  const showRepeat = offerRepeat(repeatName, variant)
  /**
   * The name "Same" last put in the box, until the operator types. While the
   * box still holds exactly that, Studio's "Same name as ..." warning stays
   * quiet: the button would otherwise draw a warning about the very thing it
   * just did, and the new row would push List down under their thumb.
   * Typing anything clears it, so a name they type themselves still warns.
   */
  const [sameFill, setSameFill] = useState('')
  const fillSame = (name: string) => {
    setVariant(name)
    setSameFill(name)
  }
  const typeVariant = (value: string) => {
    setVariant(value)
    setSameFill('')
  }
  const [price, setPrice] = useState('')
  const [stock, setStock] = useState('')
  const unitCost = useCost()
  const costCurrencies = useOfferedCostCurrencies()
  /**
   * "Use previous" on price, stock and cost (Brien, 9 Dec): the variation
   * "Same" repeats, with its figures. The last one saved from this form
   * (kept with its listing, as lastSaved is), else the listing's newest.
   */
  const [lastDetails, setLastDetails] = useState<(PrevDetails & { listingId: string }) | null>(null)
  const prev = previousDetails(lastDetails?.listingId === listing.listing_id ? lastDetails : null, earlierDetails)
  const priceInput = useRef<HTMLInputElement | null>(null)
  const stockInput = useRef<HTMLInputElement | null>(null)
  const costInput = useRef<HTMLInputElement | null>(null)
  // Each box's width, so a box too narrow for a chip's figure gets the icon alone.
  const priceWidth = useBoxWidth(priceInput)
  const stockWidth = useBoxWidth(stockInput)
  const costWidth = useBoxWidth(costInput)
  const showPrevPrice = !!prev && offerFill(prev.price, price)
  const showPrevStock = !!prev && offerFill(prev.stock, stock)
  const showPrevCost = costSupported && offerCostFill(prev, unitCost.cost, unitCost.currency, costCurrencies)
  /** The three buttons, for either look. */
  const prevFill = (tone: 'studio' | 'classic') => ({
    price:
      showPrevPrice && prev ? (
        <PrevFillButton
          hint={prev.price}
          label={`Use previous price S$${prev.price}`}
          input={priceInput}
          onFill={() => setPrice(prev.price)}
          tone={tone}
          typed={price}
          width={priceWidth}
        />
      ) : null,
    stock:
      showPrevStock && prev ? (
        <PrevFillButton
          hint={prev.stock}
          label={`Use previous stock ${prev.stock}`}
          input={stockInput}
          onFill={() => setStock(prev.stock)}
          tone={tone}
          typed={stock}
          width={stockWidth}
        />
      ) : null,
    cost:
      showPrevCost && prev ? (
        <PrevFillButton
          hint={costHint(prev)}
          label={`Use previous cost ${costHint(prev)}`}
          input={costInput}
          onFill={() => {
            // The amount and its currency together: a figure never loses its
            // currency, and one copied with it is not asked about (useCost).
            unitCost.copyCost(prev.cost, prev.currency)
          }}
          tone={tone}
          typed={unitCost.cost}
          width={costWidth}
        />
      ) : null,
  })
  // The photo, base64-encoded once when it is taken. Encoding here rather
  // than at push time means the cost is paid while the operator is still
  // framing the next product, not while they are waiting for a queue to drain.
  const [photoBase64, setPhotoBase64] = useState<string | null>(null)
  const online = useOnlineStatus()
  const [busy, setBusy] = useState<'' | 'uploading' | 'naming' | 'saving'>('')
  /** Voice's feedback, rendered under the button grid rather than inside it. */
  const [voiceStatus, setVoiceStatus] = useState({ heard: '', notice: '', error: '' })
  /**
   * Studio: a voice answer the snapper changed — what was said, and what it
   * became — so one tap puts the words back as said. Shown only while the
   * field still holds the snapped name.
   */
  const [snapNote, setSnapNote] = useState<{ raw: string; name: string; from: 'voice' | 'ai' } | null>(null)
  const [error, setError] = useState('')
  const objectUrl = useRef<string | null>(null)

  useEffect(
    () => () => {
      if (objectUrl.current) URL.revokeObjectURL(objectUrl.current)
    },
    [],
  )

  // What the buyer will actually see in the variant picker. The identifier
  // leads it because that is the shared vocabulary of the broadcast — the host
  // says "A7 is the blue one" and the buyer looks for A7.
  const valueName = variantValueName(identifier, variant, nameMax)
  const variantProblems = variant ? validateVariantName(valueName, nameMax) : []
  // Never a silent clip: when the name will be shortened, say to what, under
  // the box it is typed in (Studio and Classic). Null when it fits.
  const shortenedNote = buyerSeesNote(identifier, variant, nameMax)
  // With the word pad off (flag.ts), the Studio plain box keeps the pad
  // field's other warning: a name an earlier variation of this listing
  // already has.
  const plainName = variant.replace(/\s+/g, ' ').trim()
  const plainDup =
    plainName && plainName.toLowerCase() !== sameFill.toLowerCase()
      ? earlier.find((e) => e.name.replace(/\s+/g, ' ').trim().toLowerCase() === plainName.toLowerCase())
      : undefined

  // The product title comes from the listing, unchanged per SKU.
  const productTitle = listing.product_name ?? shop.brand

  async function acceptPhoto(blob: Blob) {
    if (objectUrl.current) URL.revokeObjectURL(objectUrl.current)
    objectUrl.current = URL.createObjectURL(blob)
    setPhoto(blob)
    setPhotoUrl(objectUrl.current)
    setPhotoBase64(null)
    setError('')

    // Encoded immediately, not uploaded. Nothing leaves the device until the
    // SKU is saved, so a photo taken with no signal is not a failure — it is
    // just a photo, waiting with the rest of the draft.
    //
    // Never over a save in flight: setting busy back to '' here turned List on
    // again in the middle of the previous item's save (audit, 29 Nov).
    setBusy((b) => (b === 'saving' ? b : 'uploading'))
    try {
      setPhotoBase64(await toBase64(blob))
    } catch (e: unknown) {
      setError(`Could not read the photo from this device: ${e instanceof Error ? e.message : String(e)}`)
    } finally {
      setBusy((b) => (b === 'uploading' ? '' : b))
    }
  }

  async function fillFromPhoto() {
    if (!photoBase64) {
      setError('The photo is still being read. Try again in a moment.')
      return
    }
    setBusy('naming')
    setError('')
    try {
      if (studio) {
        await fillFromPhotoInTeamStyle(photoBase64)
        return
      }
      // The listing's title goes along so the answer distinguishes this piece
      // rather than repeating what the listing already says.
      const result = await api.variantFromPhoto(photoBase64, productTitle, variant || undefined)
      if (result.variant_name) setVariant(result.variant_name)
      // Said plainly rather than left for the operator to discover on save.
      if (result.problems.length > 0) setError(result.problems[0]!)
    } catch (e: unknown) {
      setError(`Could not read the photo: ${e instanceof Error ? e.message : String(e)}`)
    } finally {
      setBusy('')
    }
  }

  /**
   * Studio's AI name: the request carries the team's conventions, the shared
   * words and up to 15 names to copy (this listing's first), and the answer
   * is snapped to the team's format within the length budget. Same model,
   * same 30 s deadline; if the word list cannot be read the request goes as
   * it always did and the answer is used as given.
   */
  async function fillFromPhotoInTeamStyle(base64: string) {
    // What the field held when the photo went: an answer only replaces that.
    // Anything typed while "Reading…" showed is the operator's and stays.
    const sent = variant
    let tools: Awaited<ReturnType<typeof loadSnap>> | null = null
    try {
      tools = await loadSnap()
    } catch {
      tools = null
    }
    const st = tools?.[1].getWordPadState()
    let style: VariantStyle | undefined
    try {
      style =
        tools && st
          ? tools[0].teamStyle({ identifier, earlier, typed: variant, config: st.config, model: st.model })
          : undefined
    } catch {
      style = undefined
    }
    const result = await api.variantFromPhoto(base64, productTitle, variant || undefined, style)
    if (!result.variant_name?.trim()) {
      setError(result.problems[0] ?? 'The AI gave no name for this photo. Type it, or try again.')
      return
    }
    let name = result.variant_name.trim()
    try {
      if (tools && st) name = tools[0].finishAiName(result.variant_name, { config: st.config, identifier }).name
    } catch {
      name = result.variant_name.trim()
    }
    // Nothing usable left (an answer of emoji alone): said, and the field kept.
    if (!name) {
      setError('The AI gave no usable name for this photo. Type it, or try again.')
      return
    }
    if (variantNow.current !== sent) return
    variantNow.current = name
    setVariant((cur) => (cur === sent ? name : cur))
    // The model's own answer one tap away, as for voice.
    const same = (a: string) => a.replace(/\s+/g, ' ').trim()
    setSnapNote(same(name) === same(result.variant_name) ? null : { raw: result.variant_name.trim(), name, from: 'ai' })
    // Checked as the buyer will see it, identifier and all.
    const problems = validateVariantName(variantValueName(identifier, name, nameMax), nameMax)
    if (problems.length > 0) setError(problems[0]!.message)
  }

  /**
   * Studio: a spoken name, snapped to the team's words; the words as said on
   * any failure. The price and stock the AI heard are taken off the end too,
   * if the spoken words still carry them ("… velvet blue 25 4pcs").
   */
  async function snapVoice(said: string, heard: { price?: string; stock?: number } = {}) {
    try {
      const [{ snapSpoken }, { getWordPadState }] = await loadSnap()
      // The price and stock come off before the name is fitted to the limit.
      const r = snapSpoken(said, { config: getWordPadState().config, identifier, heard })
      const name = r.name || said
      // Only while the field still holds the words as said: anything typed
      // while the snapper loaded is the operator's and stays.
      setVariant((cur) => (cur === said ? name : cur))
      const same = (a: string) => a.replace(/\s+/g, ' ').trim().toLowerCase()
      setSnapNote(same(name) === same(said) ? null : { raw: said, name, from: 'voice' })
    } catch {
      setSnapNote(null)
    }
  }

  function applyVoice(fields: {
    name?: string
    variant?: string
    spoken?: string
    price?: string
    stock?: number
    weightKg?: string
    dimensions?: { length: string; width: string; height: string }
  }) {
    // Only overwrite what was actually heard, so speaking a price does not
    // wipe a name already typed.
    //
    // Both spoken name fields land on the variant, because there is nowhere
    // else for them to go: describing the item on air IS describing the
    // variation. `variant` wins when the model returned both, since it is the
    // more specific of the two.
    const spokenName = fields.variant || fields.name
    if (studio) {
      // The item as said (size and all) when the backend gives it, snapped
      // to the team's words before it lands.
      const said = (fields.spoken || spokenName || '').trim()
      if (said) {
        setVariant(said)
        void snapVoice(said, { price: fields.price, stock: fields.stock })
      }
    } else if (spokenName) setVariant(spokenName)
    if (fields.price) setPrice(fields.price)
    if (fields.stock !== undefined) setStock(String(fields.stock))
    // Spoken weight and dimensions are deliberately ignored: both are fixed
    // declarations now, so accepting them here would silently reintroduce a
    // field nobody can see or correct.
  }

  const problems = [
    ...variantProblems,
    // Required, not optional. It is the only text this SKU contributes, and a
    // listing of a hundred variations all called "A1", "A2"… is unusable to a
    // buyer even though TikTok would accept it.
    ...(variant.trim() ? [] : [{ field: 'variant_name', message: 'Variant name is required.' }]),
    ...validatePrice(price),
    ...(costSupported ? validateCost(unitCost.cost) : []),
    ...validateStock(Number.parseInt(stock, 10)),
    ...validateWeight(DEFAULT_WEIGHT_KG),
    ...(photo ? [] : [{ field: 'photo', message: 'A photo is required.' }]),
  ]

  // Studio: labelled fields, and a List button that says what is missing (a
  // disabled button with no reason sent a host on camera looking down to work
  // it out). Classic is unchanged.
  const studio = useSkin() === 'studio'
  useEffect(() => {
    if (studio) {
      // The pad itself only while it is switched on (wordpad/flag.ts); the
      // snapper is voice's and AI name's, and stays.
      if (WORDPAD_ON) void loadWordPad().catch(() => {})
      // With the pad off, voice and AI name still tidy with the team's
      // current words: one silent read a session, never a write.
      void loadSnap()
        .then(([, store]) => {
          if (!WORDPAD_ON) store.refreshWordList()
        })
        .catch(() => {})
    }
  }, [studio])
  const empty = [
    ...(photo ? [] : ['photo']),
    ...(variant.trim() ? [] : ['name']),
    ...(price.trim() ? [] : ['price']),
    ...(stock.trim() ? [] : ['stock']),
  ]
  const fieldWord: Record<string, string> = {
    photo: 'photo', variant_name: 'name', price: 'price', stock: 'stock', cost: 'cost', weight_kg: 'weight',
  }
  const listLabel =
    busy === 'saving'
      ? 'Listing…'
      : reserving && online
        ? `Reserving ${identifier}…`
      : !studio
        ? `List ${identifier}`
        : empty.length > 0
          ? `Add ${empty.length > 1 ? empty.slice(0, -1).join(', ') + ' & ' + empty[empty.length - 1] : empty[0]} to list ${identifier}`
          : problems.length > 0
            ? `Check ${fieldWord[problems[0]!.field] ?? 'the details'} to list ${identifier}`
            : `List ${identifier}`
  const listDisabledStyle = studio ? 'disabled:bg-chip2 disabled:text-fg2' : 'disabled:opacity-40'

  async function save() {
    if (problems.length > 0) {
      setError(problems[0]!.message)
      return
    }
    // A cost is saved in a currency someone chose: asked once per phone (Brien, 10 Dec).
    const costCurrency = costSupported && unitCost.cost.trim() ? await unitCost.confirmCurrency() : unitCost.currency
    if (!costCurrency) return
    setBusy('saving')
    setError('')
    try {
      const draft: Draft = {
        draft_id: crypto.randomUUID(),
        listing_id: listing.listing_id,
        // Groups this SKU with the rest of the same factory run, so the queue
        // pushes them one at a time against one listing.
        stream_id: listing.listing_id,
        // Only set when a listing has filled up and its work moves to a new one.
        continues_from: null,
        shop_id: shop.shop_id,
        identifier,
        // The listing's product title, carried for the record. TikTok already
        // holds it on the product and it is not resent per variation.
        title: productTitle,
        variant_name: variant.trim(),
        price,
        ...(costSupported && unitCost.cost.trim() ? { cost: unitCost.cost.trim(), cost_currency: costCurrency } : {}),
        stock: Number.parseInt(stock, 10),
        weight_kg: DEFAULT_WEIGHT_KG,
        dimensions: { ...DEFAULT_DIMENSIONS },
        include_dims_in_title: false,
        image_preview: photoUrl,
        tiktok_image_uri: null,
        tiktok_attribute_image_uri: null,
        status: 'queued',
        error: null,
        // Generated here, before any network call, so a retry after a timeout
        // reuses the same key and TikTok returns the original product.
        idempotency_key: crypto.randomUUID(),
        created_at: new Date().toISOString(),
      }
      await enqueue(draft, photo)
      setLastSaved({ listingId: listing.listing_id, identifier, name: draft.variant_name ?? '' })
      setLastDetails({ listingId: listing.listing_id, ...detailsOf(draft) })

      // Clear everything that varies per product. Weight and dimensions are
      // constants now, so there is nothing to preserve between SKUs.
      //
      // Cleared as soon as the draft is safe, before onSaved: anything the
      // operator enters while onSaved runs is the NEXT item, and clearing
      // after it wiped that item's photo and fields (audit, 29 Nov).
      setPhoto(null)
      setPhotoUrl(null)
      setPhotoBase64(null)
      setVariant('')
      setSameFill('')
      setPrice('')
      setStock('')
      unitCost.setCost('')
      await onSaved()
    } catch (e: unknown) {
      setError(`Could not save: ${e instanceof Error ? e.message : String(e)}`)
    } finally {
      setBusy('')
    }
  }

  /**
   * Studio's add form, per the design canvas (Brien, 29 Nov).
   *
   * The photo is a big square with its four actions laid over it (see
   * PhotoBlock), the next SKU rides on the photo as a pill, and price, stock
   * and cost share one labelled row where a phone is wide enough — three
   * fields that are filled together, read together. Same fields, handlers and
   * List button as Classic; only the arrangement differs.
   *
   * On a phone there is no card around it: the card's padding came straight
   * off the photo's width. On an iPad it is a panel beside the list.
   */
  if (studio) {
    // Said under the row, like CostField says it under its box: a bad cost
    // stops the List button, and a disabled button with no reason is a dead
    // end mid-stream (review, 29 Nov). The same rules and wording as there.
    const costProblem = !costSupported
      ? ''
      : unitCost.cost.includes(',')
        ? 'Use a point for decimals, and no commas: 1500, not 1,500.'
        : (validateCost(unitCost.cost)[0]?.message ?? '')
    const field =
      'w-full min-w-0 h-13 bg-sunken border border-line rounded-[16px] px-3.5 text-base text-fg outline-none focus:border-accent'
    const label = 'flex flex-col gap-1.5 min-w-0 text-xs text-muted'
    const fills = prevFill('studio')
    return (
      // `listing-form-panel`: on a landscape iPad the panel is the column's
      // full height and scrolls inside itself (index.css, Studio iPad).
      <div className="listing-form-panel space-y-3 md:bg-raised md:border md:border-line2 md:rounded-[28px] md:p-5">
        {/* The next SKU is on the photo; this row keeps the prefix editor and
            Bulk add one tap away, each a full-size target. */}
        <div className="flex items-center gap-2 -my-1">
          <button
            onClick={onEditPrefix}
            className="min-h-11 inline-flex items-center gap-1.5 text-xs text-muted"
            aria-label={`Next SKU ${identifier}. Change the prefix.`}
          >
            Prefix <span className="font-mono text-fg2">{prefix}</span>
            <span className="text-faint underline underline-offset-3">change</span>
          </button>
          <span className="flex-1" />
          <button
            onClick={onBulkAdd}
            className="min-h-11 px-3 rounded-full bg-chip text-xs font-medium text-fg2 shrink-0"
          >
            Bulk add
          </button>
        </div>

        <PhotoBlock
          preview={photoUrl}
          busy={busy === 'uploading'}
          onCapture={acceptPhoto}
          identifier={identifier}
          voice={<VoiceCapture onFields={applyVoice} onStatus={setVoiceStatus} />}
          aiName={
            <ActionButton
              onClick={() => void fillFromPhoto()}
              disabled={!photoBase64 || busy !== ''}
              tone="plain"
              icon="sparkle"
            >
              {busy === 'naming' ? 'Reading…' : 'AI name'}
            </ActionButton>
          }
        />

        {voiceStatus.heard && <p className="text-xs text-faint italic">Heard: {voiceStatus.heard}</p>}
        {/* The snapper changed what was said: the words as said, one tap away. */}
        {snapNote && variant === snapNote.name && (
          <div className="flex items-center gap-2 -my-1">
            <p className="flex-1 min-w-0 text-xs text-faint truncate">
              {snapNote.from === 'ai' ? 'AI wrote' : 'Said'}: “{snapNote.raw}”
            </p>
            <button
              type="button"
              onClick={() => {
                setVariant(snapNote.raw)
                setSnapNote(null)
              }}
              aria-label={`Undo snap: put back “${snapNote.raw}”`}
              className="shrink-0 min-h-11 px-3 rounded-[12px] border border-line text-xs font-semibold text-fg2"
            >
              Undo snap
            </button>
          </div>
        )}
        {voiceStatus.notice && <p className="text-xs text-info">{voiceStatus.notice}</p>}
        {voiceStatus.error && <p className="text-xs text-warn">{voiceStatus.error}</p>}

        {/* With the word pad on: the keyboard as before, with one row of the
            team's next words and the pad a tap away (Brien approved, 5 Dec).
            Switched off for now (wordpad/flag.ts): the plain box alone. Either
            way the value is the same variant state typing sets. */}
        {(() => {
          // "Same" sits inside the box's right end (Brien, 6 Dec): no new
          // row, and the box takes right padding only while it shows.
          const plain = (
            <label className={label}>
              Variant name
              <div className="relative">
                <input
                  ref={nameInput}
                  value={variant}
                  onChange={(e) => typeVariant(e.target.value)}
                  inputMode="text"
                  autoComplete="off"
                  autoCorrect="off"
                  spellCheck={false}
                  placeholder="Say it, or type it"
                  aria-label="Variant name"
                  className={field}
                  style={showRepeat ? { paddingRight: REPEAT_PAD } : undefined}
                />
                {showRepeat && <RepeatNameButton name={repeatName} input={nameInput} onFill={fillSame} tone="studio" />}
              </div>
            </label>
          )
          return WORDPAD_ON ? (
            <Suspense fallback={plain}>
              <WordPadField
                identifier={identifier}
                value={variant}
                onChange={setVariant}
                earlier={earlier}
                nameMax={nameMax}
                inputClassName={field}
                labelClassName={label}
              />
            </Suspense>
          ) : (
            plain
          )
        })()}
        {/* The two checks the word pad field carried in keyboard mode too
            (WordPad.tsx): kept with the pad switched off. */}
        {!WORDPAD_ON && plainDup && (
          <p className="text-xs text-warn -mt-1.5">
            Same name as {plainDup.identifier} — change a word so buyers can tell them apart.
          </p>
        )}
        {!WORDPAD_ON && shortenedNote && (
          <p className="text-xs text-warn -mt-1.5 break-words" data-testid="buyer-sees-note">
            {shortenedNote}
          </p>
        )}
        {/* TikTok's own ceiling, shown as it is approached rather than
            discovered on rejection. */}
        {variantProblems.map((p) => (
          <p key={p.message} className="text-xs text-warn -mt-1.5">
            {p.message}
          </p>
        ))}

        {/* One row of three from 360 px; below that, price and stock share a
            row and the cost takes the next, as before. */}
        <div className={`grid grid-cols-2 gap-2${costSupported ? ' min-[360px]:grid-cols-3' : ''}`}>
          {/* "Use previous" sits inside each box's right end, as "Same"
              does in the name box (Brien, 9 Dec); the placeholder is
              hidden while it shows, since the chip says it better. */}
          <label className={label}>
            Price (SGD)
            <div className="relative">
              <input
                ref={priceInput}
                inputMode="decimal"
                value={price}
                onChange={(e) => setPrice(e.target.value)}
                placeholder="18.90"
                aria-label="Price in Singapore dollars"
                className={fills.price ? `${field} placeholder:text-transparent` : field}
                style={fills.price && prev ? { paddingRight: fillPad(prev.price, price, priceWidth) } : undefined}
              />
              {fills.price}
            </div>
          </label>
          <label className={label}>
            Stock
            <div className="relative">
              <input
                ref={stockInput}
                inputMode="numeric"
                value={stock}
                onChange={(e) => setStock(e.target.value)}
                placeholder="e.g. 4"
                aria-label="Stock"
                className={fills.stock ? `${field} placeholder:text-transparent` : field}
                style={fills.stock && prev ? { paddingRight: fillPad(prev.stock, stock, stockWidth) } : undefined}
              />
              {fills.stock}
            </div>
          </label>
          {costSupported && (
            <label className={`${label} col-span-2 min-[360px]:col-span-1`}>
              Cost · {unitCost.currency}
              <div className="relative">
                <input
                  ref={costInput}
                  inputMode="decimal"
                  value={unitCost.cost}
                  // A decimal comma ("4,50") is a decimal point; any other comma
                  // ("1,500") is left as typed and refused, as in CostField.
                  onChange={(e) => {
                    const v = e.target.value
                    unitCost.setCost(/^\d+,\d{1,2}$/.test(v) ? v.replace(',', '.') : v)
                  }}
                  aria-invalid={costProblem ? true : undefined}
                  placeholder="optional"
                  aria-label={`Cost (optional), in ${unitCost.currency}`}
                  className={fills.cost ? `${field} placeholder:text-transparent` : field}
                  style={fills.cost && prev ? { paddingRight: fillPad(costHint(prev), unitCost.cost, costWidth) } : undefined}
                />
                {fills.cost}
              </div>
            </label>
          )}
        </div>

        {/* What the buyer sees, and the cost's currency: a figure never loses
            its currency, so the choice sits right under the box it applies to. */}
        <div className="flex items-start gap-2">
          <p className="flex-1 min-w-0 text-xs text-faint break-words no-inflate pt-1">
            Buyers see “<span className="text-fg2">{variant.trim() ? valueName : `${identifier} …`}</span>”
            {variant.trim() && (
              <span className="text-ghost">
                {' '}
                · {valueName.length}/{nameMax}
              </span>
            )}
            .{costSupported && ' Cost stays with us, never on TikTok.'}
          </p>
          {costSupported && (
            <div role="group" aria-label="Cost currency" className="flex shrink-0 rounded-[12px] bg-sunken border border-line p-0.5">
              {costCurrencies.map((c) => (
                <button
                  key={c}
                  type="button"
                  onClick={() => unitCost.setCurrency(c)}
                  aria-pressed={unitCost.currency === c}
                  className={`min-h-11 min-w-12 px-2.5 rounded-[10px] text-xs font-medium transition-colors ${
                    unitCost.currency === c ? 'bg-chip2 text-fg' : 'text-muted hover:text-fg'
                  }`}
                >
                  {c}
                </button>
              ))}
            </div>
          )}
        </div>
        {costProblem && (
          <p role="alert" className="text-xs text-bad -mt-1.5">
            {costProblem}
          </p>
        )}
        {costSupported && (
          <MixedCurrencyNote
            cost={unitCost.cost}
            currency={unitCost.currency}
            others={costCurrenciesHere}
            onSwitch={unitCost.setCurrency}
          />
        )}
        {unitCost.currencyQuestion}

        {error && <p className="text-xs text-bad">{error}</p>}

        {/* The List button as in Classic: in the panel on an iPad, and on a
            phone the bar fixed above the tab bar, always in reach. */}
        <button
          onClick={save}
          disabled={busy !== '' || problems.length > 0 || (reserving && online)}
          className={`hidden md:flex w-full min-h-11 items-center justify-center rounded-lg bg-accent hover:bg-accent-hover ${listDisabledStyle} text-sm font-semibold text-white transition-colors`}
        >
          {listLabel}
        </button>

        <div
          className="md:hidden fixed left-0 right-0 z-10 px-3 py-1.5 bg-surface border-t border-line2"
          style={{ bottom: 'calc(3.5rem + env(safe-area-inset-bottom))' }}
        >
          <div className="max-w-5xl mx-auto">
            <button
              onClick={save}
              disabled={busy !== '' || problems.length > 0 || (reserving && online)}
              className={`w-full min-h-11 flex items-center justify-center rounded-xl bg-accent hover:bg-accent-hover ${listDisabledStyle} text-[15px] font-semibold text-white transition-colors`}
            >
              {listLabel}
            </button>
          </div>
        </div>
      </div>
    )
  }

  const fills = prevFill('classic')
  return (
    <div className="bg-raised border border-line2 rounded-xl p-3 space-y-2.5">
      {/*
        The identifier IS the header, at 22px in amber.

        It used to have a card of its own — a 130 px block holding a prefix
        input, the next number and two lines of help — above a card that
        repeated the same identifier in 12px grey. One number, stated once,
        where the eye already is. Tapping it opens the prefix editor.
      */}
      <div className="flex items-baseline gap-2">
        <button
          onClick={onEditPrefix}
          className="font-mono text-[22px] font-semibold text-identifier tracking-wide leading-none"
          aria-label={`Next SKU ${identifier}. Change the prefix.`}
        >
          {identifier}
        </button>
        <span className="text-xs text-faint min-w-0 truncate">next SKU · prefix {prefix}</span>
        <span className="flex-1" />
        <button onClick={onBulkAdd} className="text-xs text-muted underline underline-offset-3 shrink-0">
          Bulk add
        </button>
      </div>

      <PhotoBlock
        preview={photoUrl}
        busy={busy === 'uploading'}
        onCapture={acceptPhoto}
        voice={<VoiceCapture onFields={applyVoice} onStatus={setVoiceStatus} />}
        aiName={
          <ActionButton
            onClick={() => void fillFromPhoto()}
            disabled={!photoBase64 || busy !== ''}
            tone="plain"
            icon="sparkle"
          >
            {busy === 'naming' ? 'Reading…' : 'AI name'}
          </ActionButton>
        }
      />

      {/* Voice's own feedback, under the grid where a sentence fits. */}
      {voiceStatus.heard && <p className="text-xs text-faint italic">Heard: {voiceStatus.heard}</p>}
      {voiceStatus.notice && <p className="text-xs text-info">{voiceStatus.notice}</p>}
      {voiceStatus.error && <p className="text-xs text-warn">{voiceStatus.error}</p>}

      {/* One text field, because one is all a variation has. The product name
          is the listing's, shown in the bar above, not typed again here.

          The buyer-facing preview sits directly under the field instead of in
          a box of its own: it is what this field produces, so putting 12px of
          padding and a background between them made it read as a separate
          fact. */}
      <div className="space-y-1">
        {/* "Same" repeats the last name, inside the box (Brien, 6 Dec). */}
        <div className="relative">
          <input
            ref={nameInput}
            value={variant}
            onChange={(e) => typeVariant(e.target.value)}
            placeholder="Variant name — say it, or type it"
            aria-label="Variant name"
            className="w-full bg-sunken border border-line rounded-lg px-3 h-11 text-sm text-fg outline-none focus:border-accent"
            style={showRepeat ? { paddingRight: REPEAT_PAD } : undefined}
          />
          {showRepeat && <RepeatNameButton name={repeatName} input={nameInput} onFill={fillSame} tone="classic" />}
        </div>
        {/* The preview IS what buyers see, so when the name will be shortened
            it becomes the note itself (warn colour, "Buyers will see:")
            rather than a second copy of the same words underneath. */}
        {variant.trim() && shortenedNote ? (
          <p className="text-xs text-warn break-words no-inflate pl-0.5" data-testid="buyer-sees-note">
            {shortenedNote}
            <span className="text-ghost font-mono"> · {valueName.length}/{nameMax}</span>
          </p>
        ) : variant.trim() ? (
          <p className="text-xs font-mono text-muted break-words no-inflate pl-0.5">
            {valueName}
            <span className="text-ghost"> · {valueName.length}/{nameMax}</span>
          </p>
        ) : (
          <p className="text-xs font-mono text-ghost pl-0.5">{identifier} · name it above</p>
        )}
        {/* TikTok's own ceiling, shown as it is approached rather than
            discovered on rejection. */}
        {variantProblems.map((p) => (
          <p key={p.message} className="text-xs text-warn pl-0.5">
            {p.message}
          </p>
        ))}
      </div>

      <div className="grid grid-cols-2 gap-2">
        <div className="relative">
          <span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm text-faint pointer-events-none">
            $
          </span>
          <input
            ref={priceInput}
            inputMode="decimal"
            value={price}
            onChange={(e) => setPrice(e.target.value)}
            placeholder="Price"
            aria-label="Price in Singapore dollars"
            // While the chip shows its figure, the figure says what goes here,
            // as in Studio: a placeholder cut to "Pric" beside it says nothing.
            className={`w-full bg-sunken border border-line rounded-lg pl-7 pr-3 h-11 text-sm text-fg outline-none focus:border-accent${
              fills.price && prev && roomForFigure(prev.price, priceWidth) ? ' placeholder:text-transparent' : ''
            }`}
            style={fills.price && prev ? { paddingRight: fillPad(prev.price, price, priceWidth) } : undefined}
          />
          {/* "Use previous", inside the box as "Same" is (Brien, 9 Dec). */}
          {fills.price}
        </div>
        <div className="relative">
          <input
            ref={stockInput}
            inputMode="numeric"
            value={stock}
            onChange={(e) => setStock(e.target.value)}
            placeholder="Stock"
            aria-label="Stock"
            className="w-full bg-sunken border border-line rounded-lg px-3 h-11 text-sm text-fg outline-none focus:border-accent"
            style={fills.stock && prev ? { paddingRight: fillPad(prev.stock, stock, stockWidth) } : undefined}
          />
          {fills.stock}
        </div>
      </div>

      {costSupported && (
        <CostField
          cost={unitCost.cost}
          onCost={unitCost.setCost}
          currency={unitCost.currency}
          onCurrency={unitCost.setCurrency}
          inputRef={costInput}
          fill={fills.cost && prev ? { button: fills.cost, pad: fillPad(costHint(prev), unitCost.cost, costWidth) } : undefined}
        />
      )}
      {costSupported && (
        <MixedCurrencyNote
          cost={unitCost.cost}
          currency={unitCost.currency}
          others={costCurrenciesHere}
          onSwitch={unitCost.setCurrency}
        />
      )}
      {unitCost.currencyQuestion}

      {error && <p className="text-xs text-bad">{error}</p>}

      {/* On a phone this is a duplicate of the fixed bar at the bottom of the
          screen, and hidden; on an iPad, where there is no bottom bar, it is
          the only one. Same handler either way. */}
      <button
        onClick={save}
        disabled={busy !== '' || problems.length > 0 || (reserving && online)}
        className={`hidden md:flex w-full min-h-11 items-center justify-center rounded-lg bg-accent hover:bg-accent-hover ${listDisabledStyle} text-sm font-semibold text-white transition-colors`}
      >
        {listLabel}
      </button>

      {/*
        The phone's List button: fixed above the tab bar, always in reach.

        Not in the card, because the card scrolls — and the whole point of the
        redesign is that the queue is on screen while a SKU is being added,
        which means the card's bottom edge is often off it. `bottom-14` clears
        the tab bar; the safe-area inset clears the home indicator.
      */}
      <div
        className="md:hidden fixed left-0 right-0 z-10 px-3 py-1.5 bg-surface border-t border-line2"
        style={{ bottom: 'calc(3.5rem + env(safe-area-inset-bottom))' }}
      >
        <div className="max-w-5xl mx-auto">
          <button
            onClick={save}
            disabled={busy !== '' || problems.length > 0 || (reserving && online)}
            className={`w-full min-h-11 flex items-center justify-center rounded-xl bg-accent hover:bg-accent-hover ${listDisabledStyle} text-[15px] font-semibold text-white transition-colors`}
          >
            {listLabel}
          </button>
        </div>
      </div>
    </div>
  )
}


