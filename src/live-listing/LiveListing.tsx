import { useCallback, useEffect, useRef, useState } from 'react'
import { api, ApiError, type TikTokProduct } from '../lib/api'
import type { Listing, Shop } from '../types'
import { MAX_SKUS_PROVEN } from '../lib/tiktok-rules'
import ListingDetail from './ListingDetail'
import { useDismiss } from '../ui/useDismiss'
import Icon from '../ui/Icon'
import PasteButton, { listingIdFrom } from '../ui/PasteButton'
import { useSkin } from '../lib/skin'
import { leaveCameraScreens } from '../capture/warmCamera'

/**
 * Pick the factory livestream to list against, or add a new one.
 *
 * Each row is one livestream at one factory, keyed by the TikTok listing id —
 * which is also the only place the business currently records which factories
 * are livestreamed from.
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

  const shown = listings.filter((l) => !l.hidden_at)
  const removed = listings.filter((l) => l.hidden_at)

  async function setHidden(listing: Listing, hidden: boolean) {
    setBusyId(listing.listing_id)
    setActionError(null)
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
      setBusyId('')
    }
  }

  const load = useCallback(() => {
    setLoading(true)
    setError('')
    // A failed load for this brand must not leave the last brand's listings
    // on screen under this one's name, where picking one would send SKUs to
    // the wrong shop.
    setListings([])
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
         * is simply ignored.
         */
        api
          .listingNames(shop.shop_id)
          .then(({ names }) => {
            if (!current || !names?.length) return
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
          })
      })
      .catch((e: unknown) => current && setError(e instanceof ApiError ? e.display : String(e)))
      .finally(() => current && setLoading(false))
    return () => {
      current = false
    }
  }, [shop.shop_id])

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
    reload()
    return () => cancelLoad.current()
  }, [reload])

  if (selected) {
    return (
      <ListingDetail
        shop={shop}
        listing={selected}
        onBack={() => setSelected(null)}
        onQueueChange={onQueueChange}
      />
    )
  }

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
          {shown.length === 0 ? (
            <p className="text-sm text-faint py-6 text-center">Every listing is in Removed below.</p>
          ) : (
            <ul className="space-y-2">
              {shown.map((listing) => (
                <li
                  key={listing.listing_id}
                  className="flex items-stretch bg-raised border border-line2 rounded-xl hover:border-accent/50 transition-colors"
                >
                  {/* The whole card still opens the listing: a tap anywhere
                      on it bubbles to this div, the name is the real button
                      (keyboard and screen readers), and only Copy stops the
                      tap (Brien, 29 Nov: a copy button next to the TikTok ID).
                      A button inside a button is not allowed. */}
                  <div
                    onClick={() => setSelected(listing)}
                    className="flex-1 min-w-0 text-left px-4 py-3 cursor-pointer"
                  >
                    {studio ? (
                      <>
                        <button type="button" className="block w-full text-left">
                          <span className="block text-base text-fg font-semibold leading-snug">
                            {listing.product_name || listing.listing_id}
                          </span>
                          {listing.supplier && (
                            <span className="block text-[13px] text-muted mt-0.5">{listing.supplier}</span>
                          )}
                        </button>
                        <div className="flex items-center gap-2 mt-1 min-w-0">
                          <p className="text-[11px] font-mono text-faint truncate">TikTok ID {listing.listing_id}</p>
                          <CopyId id={listing.listing_id} />
                        </div>
                      </>
                    ) : (
                      <>
                        <div className="flex items-center gap-2 min-w-0">
                          <p className="text-xs font-mono text-ref truncate">{listing.listing_id}</p>
                          <CopyId id={listing.listing_id} />
                        </div>
                        <button type="button" className="block w-full text-left">
                          {listing.product_name ? (
                            <span className="block text-sm text-fg font-medium mt-0.5">{listing.product_name}</span>
                          ) : (
                            <span className="sr-only">Open {listing.listing_id}</span>
                          )}
                          {listing.supplier && (
                            <span className="block text-xs text-faint mt-0.5">{listing.supplier}</span>
                          )}
                        </button>
                      </>
                    )}
                  </div>
                  <button
                    onClick={() => {
                      setActionError(null)
                      setHiding(listing)
                    }}
                    disabled={busyId === listing.listing_id}
                    aria-label={`Remove ${listing.product_name || listing.listing_id} from this list`}
                    className={`shrink-0 ${studio ? 'w-16 flex-col gap-0.5 text-[11px]' : 'w-12'} min-h-11 flex items-center justify-center text-faint hover:text-fg border-l border-line2 disabled:opacity-50`}
                  >
                    <Icon name="close" />
                    {studio && <span>Hide</span>}
                  </button>
                </li>
              ))}
            </ul>
          )}

          {removed.length > 0 && (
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
        </>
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

/**
 * Copies a TikTok listing ID (Brien, 29 Nov). For pasting into Seller Center
 * or a message without selecting a long number by hand. Says "Copied" for a
 * moment so a tap is seen to have worked.
 */
function CopyId({ id }: { id: string }) {
  const [done, setDone] = useState(false)
  async function copy() {
    let ok = false
    try {
      await navigator.clipboard.writeText(id)
      ok = true
    } catch {
      // Older browsers, or no clipboard permission: the old way.
      try {
        const t = document.createElement('textarea')
        t.value = id
        t.setAttribute('readonly', '')
        t.style.position = 'fixed'
        t.style.opacity = '0'
        document.body.appendChild(t)
        t.select()
        ok = document.execCommand('copy')
        t.remove()
      } catch {
        ok = false
      }
    }
    if (ok) {
      setDone(true)
      setTimeout(() => setDone(false), 1500)
    }
  }
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation()
        void copy()
      }}
      aria-label={done ? `Copied TikTok ID ${id}` : `Copy TikTok ID ${id}`}
      className="shrink-0 min-h-11 min-w-11 px-2.5 rounded-lg text-[11px] font-medium text-muted hover:text-fg hover:bg-chip2 inline-flex items-center justify-center"
    >
      {done ? 'Copied' : 'Copy'}
    </button>
  )
}
