import { lazy, memo, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { toSquareJpeg } from '../capture/camera'
import { formatIdentifier, parseIdentifier } from '../lib/identifiers'
import {
  validateVariantName,
  validateCost,
  validatePrice,
  validateStock,
  variantValueName,
  buyerSeesNote,
  DEFAULT_WEIGHT_KG,
  DEFAULT_DIMENSIONS,
  VALUE_NAME_PROVEN,
  STOCK_MIN,
  STOCK_MAX,
  type CostCurrency,
  type Violation,
} from '../lib/tiktok-rules'
import { enqueue } from '../offline/queue'
import { api } from '../lib/api'
import type { Draft, Listing, Shop } from '../types'
import Icon from '../ui/Icon'
import CostField, { MixedCurrencyNote, useCost, useOfferedCostCurrencies } from './CostField'
import { costHint, fillPad, offerCostFill, offerFill, PrevFillButton, useBoxWidth, type PrevDetails } from './PrevFill'
import { useSkin } from '../lib/skin'
import type { EarlierName } from '../wordpad/WordPad'
import BulkCamera from './BulkCamera'
import { WORDPAD_ON } from '../wordpad/flag'

/**
 * Studio only, and loaded only there (as the listing screen loads the word
 * pad): Classic never fetches this code.
 */
const loadWordPad = () => import('../wordpad/WordPad')
const loadStrip = () => import('../wordpad/BulkStrip')
const WordPadField = lazy(loadWordPad)
const BulkStrip = lazy(loadStrip)
const NO_EARLIER: readonly EarlierName[] = []

/**
 * A photo's quantity as typed, as a number for validateStock: digits only, so
 * "2.5", "-1" and "" are all refused rather than quietly read as 2, 1 or 0.
 */
export function parseQty(qty: string): number {
  const t = qty.trim()
  return /^\d+$/.test(t) ? Number(t) : Number.NaN
}

/** What a per-photo quantity must be, in the row's own word. */
export const QTY_RULE = `Qty must be a whole number from ${STOCK_MIN} to ${STOCK_MAX.toLocaleString('en-US')}.`

/** How many recent shots the camera's strip shows. */
const CAMERA_THUMBS = 12

/**
 * The shared details of a batch: everything Bulk Add asks for once.
 *
 * Kept by the screen that opens Bulk Add, not by Bulk Add itself, because the
 * sheet unmounts it on close and the next batch is usually the same piece in
 * more designs (29 Nov, for India).
 */
export interface BulkDetails {
  name: string
  price: string
  /**
   * The shared stock Classic used to ask for. Both styles now ask per photo
   * (Studio 5 Dec, Classic 7 Dec) and carry this through untouched, so
   * details saved by an older build still load.
   */
  stock: string
  cost: string
  currency?: CostCurrency
  /** Studio: the word tab last used for designs, kept for the next batch. */
  designTab?: string
}

/** The strip's one-step Undo: a design tap, or a photo removed from the strip. */
type StripUndo =
  | { kind: 'design'; id: number; design: string; active: number }
  | { kind: 'photo'; photo: BulkPhoto; index: number }

/** One picked photo: the full image to upload, a small one to look at. */
interface BulkPhoto {
  id: number
  /** The full square JPEG. This is what goes to IndexedDB and on to TikTok. */
  blob: Blob
  /** Object URL of the small preview, for the tile and the draft. */
  url: string
  /**
   * The small preview itself, null when it could not be made. Saved beside
   * the draft so the queue's row draws this, not the 1600 px photo (29 Nov
   * audit).
   */
  small: Blob | null
  /** Optional words that tell this piece from the others, e.g. "peacock". */
  design: string
  /**
   * How many of this one are available, as typed (Brien, 5 Dec: "blue, qty
   * 1; yellow, qty 3"). Studio first; Classic too since 7 Dec.
   */
  qty: string
}

/**
 * Edge of the grid preview. A tile is under 100 px on a phone, so 300 px is
 * already sharp on a 3x screen, and it is IMAGE_MIN_PX, which toSquareJpeg
 * never goes below anyway.
 */
const PREVIEW_PX = 300

/**
 * Bulk add: one set of details, many photos.
 *
 * Carried over from the app being replaced. It exists because a factory run is
 * often the same product in a dozen finishes — same name, same price, same
 * stock, different photo. Entering that twelve times is the kind of friction
 * that makes people stop using a tool mid-livestream.
 *
 * Each photo becomes its own variation with its own sequential identifier, so
 * a gallery of twelve produces A5 through A16 in one action.
 *
 * Sharing one variant name across all twelve is safe even though TikTok
 * forbids duplicate values under an attribute: the identifier is prepended, so
 * "A5 Ceramic Bowl" and "A6 Ceramic Bowl" are distinct. Refine them
 * individually afterwards if a finish deserves its own name — or give a photo
 * its design here, under its tile, and it is added to that one's name.
 *
 * India (2–8 Dec) is the extreme case: forty one-piece items, same size, same
 * cost, stock 1, differing only by design. Hence stock defaulting to 1, the
 * details surviving from one batch to the next, and photos kept small in
 * memory until they are queued.
 */
export default function BulkAdd({
  shop,
  listing,
  startIdentifier,
  onSaved,
  costSupported = false,
  costCurrenciesHere = [],
  embedded = false,
  initial,
  onDetailsChange,
  roomLeft,
  heldSeq,
  onStateChange,
  earlier,
  previous = null,
  nameMax = VALUE_NAME_PROVEN,
}: {
  shop: Shop
  listing: Listing
  /** This shop's value-name length (listingState.value_name_max). */
  nameMax?: number
  /** The next free identifier, e.g. "A5". Subsequent SKUs continue from it. */
  startIdentifier: string
  /** The backend says it stores costs. Without it, no cost box. */
  costSupported?: boolean
  /** The currencies this listing's other costs are in, most common first (mixed-currency warning). */
  costCurrenciesHere?: readonly CostCurrency[]
  /**
   * After a save, with how many SKUs it numbered. `partial` when the run
   * stopped part way: the rest are still on screen, so do not close it.
   */
  onSaved: (count: number, renumbered: boolean, info: { partial: boolean }) => Promise<void>
  /**
   * Rendered inside a sheet that was opened to do exactly this: open straight
   * away, and leave closing to the sheet's own X.
   */
  embedded?: boolean
  /** The shared details the last batch left, read once on mount. */
  initial?: BulkDetails
  /** The shared details as they change, so the next batch can start from them. */
  onDetailsChange?: (details: BulkDetails) => void
  /** Variations this listing still has room for, when known. */
  roomLeft?: number
  /**
   * The number this phone already holds for the listing (the screen's claim),
   * when it is the first one shown. Bulk Add then reserves only the rest.
   */
  heldSeq?: number
  /** Whether a save is running and how many photos are picked, for the close guard. */
  onStateChange?: (state: { busy: boolean; photos: number }) => void
  /** This listing's names, oldest first, identifiers off: the word pad's suggestions (Studio). */
  earlier?: readonly EarlierName[]
  /** The listing's newest variation, for "use previous" on price and cost (Brien, 9 Dec). */
  previous?: PrevDetails | null
}) {
  const studio = useSkin() === 'studio'
  const [open, setOpen] = useState(embedded)
  const [photos, setPhotos] = useState<BulkPhoto[]>([])
  const [name, setName] = useState(initial?.name ?? '')
  const [price, setPrice] = useState(initial?.price ?? '')
  const unitCost = useCost()
  const offeredCurrencies = useOfferedCostCurrencies()
  // "Use previous" on price and cost, as on the single form (Brien, 9 Dec).
  // Stock is each photo's own here, so it has none.
  const priceInput = useRef<HTMLInputElement | null>(null)
  const costInput = useRef<HTMLInputElement | null>(null)
  const priceWidth = useBoxWidth(priceInput)
  const costWidth = useBoxWidth(costInput)
  const tone = studio ? 'studio' : 'classic'
  const prevPrice =
    previous && offerFill(previous.price, price) ? (
      <PrevFillButton
        hint={previous.price}
        label={`Use previous price S$${previous.price}`}
        input={priceInput}
        onFill={() => setPrice(previous.price)}
        tone={tone}
        typed={price}
        width={priceWidth}
      />
    ) : null
  const prevCost =
    costSupported && previous && offerCostFill(previous, unitCost.cost, unitCost.currency, offeredCurrencies) ? (
      <PrevFillButton
        hint={costHint(previous)}
        label={`Use previous cost ${costHint(previous)}`}
        input={costInput}
        onFill={() => unitCost.copyCost(previous.cost, previous.currency)}
        tone={tone}
        typed={unitCost.cost}
        width={costWidth}
      />
    ) : null
  // The old shared stock, carried through for details saved by an older
  // build. Each photo's own quantity starts at 1 (one-piece items, India).
  const [stock] = useState(initial?.stock ?? '1')
  const [busy, setBusy] = useState(false)
  const [reading, setReading] = useState<{ done: number; total: number } | null>(null)
  const [progress, setProgress] = useState('')
  const [error, setError] = useState('')
  // The batch was numbered from a later number than shown. Kept on screen.
  const [notice, setNotice] = useState('')
  const fileRef = useRef<HTMLInputElement | null>(null)
  const shootRef = useRef<HTMLInputElement | null>(null)
  const urls = useRef<string[]>([])
  const nextId = useRef(0)
  // State is a render behind: two taps in one frame both see busy === false.
  // The ref is set synchronously, so the second tap finds it and does nothing.
  const saving = useRef(false)
  const alive = useRef(true)
  // Studio: the photo the design strip is naming, and the tab it last used.
  const [activeId, setActiveId] = useState<number | null>(null)
  const [designTab, setDesignTab] = useState<string | undefined>(initial?.designTab)
  const photosRef = useRef<BulkPhoto[]>([])
  photosRef.current = photos
  // Studio strip state lives here, not in the strip: the strip moves from
  // row to row with the active photo, and React remounts it each time it
  // changes parent, which would turn Auto next back on and lose Undo.
  const [stripAuto, setStripAuto] = useState(true)
  // Studio's camera is open: the design strip leaves the sheet's scroll alone.
  const [cameraOpen, setCameraOpen] = useState(false)
  const [stripUndo, setStripUndoState] = useState<StripUndo | null>(null)
  const stripUndoRef = useRef<StripUndo | null>(null)

  useEffect(() => {
    // Only while the word pad is switched on (wordpad/flag.ts).
    if (studio && WORDPAD_ON) {
      void loadWordPad().catch(() => {})
      void loadStrip().catch(() => {})
    }
  }, [studio])

  // The photo being named is held, not worked out afresh: naming the first
  // unnamed photo must not move the strip on by itself (Auto next decides).
  useEffect(() => {
    if (!studio || photos.length === 0 || photos.some((p) => p.id === activeId)) return
    setActiveId((photos.find((p) => !p.design.trim()) ?? photos[0]!).id)
  }, [studio, photos, activeId])

  // Object URLs are freed on unmount, or when their photo is removed — never
  // per render, since revoking one still shown in the grid would blank the
  // thumbnail. A saved photo's URL is kept: its draft carries it as the
  // preview for as long as this screen is up.
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
      urls.current.forEach((u) => URL.revokeObjectURL(u))
      urls.current = []
    }
  }, [])

  // useCost starts empty, so the last batch's cost is put back once.
  useEffect(() => {
    if (initial?.cost) unitCost.setCost(initial.cost)
    if (initial?.currency && initial.currency !== unitCost.currency) unitCost.setCurrency(initial.currency)
    // Mount only: `initial` is a starting point, not a value to follow.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    onDetailsChange?.({
      name,
      price,
      stock,
      cost: unitCost.cost,
      currency: unitCost.currency,
      ...(designTab ? { designTab } : {}),
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [name, price, stock, unitCost.cost, unitCost.currency, designTab])

  useEffect(() => {
    onStateChange?.({ busy, photos: photos.length })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [busy, photos.length])

  const parsed = parseIdentifier(startIdentifier)
  const prefix = parsed?.prefix ?? 'A'
  const firstSeq = parsed?.seq ?? 1
  const idAt = (index: number) => formatIdentifier(prefix, firstSeq + index)
  const range = (from: number, count: number) =>
    count > 1
      ? `${formatIdentifier(prefix, from)}–${formatIdentifier(prefix, from + count - 1)}`
      : formatIdentifier(prefix, from)

  // Preview against the first identifier: if the shared name is too long it
  // will be too long for every photo, so it is worth seeing before adding
  // twelve. Clipped as before — every tile loses the same words.
  const sampleValueName = variantValueName(idAt(0), name, nameMax)
  const variantProblems = name ? validateVariantName(sampleValueName, nameMax) : []

  // Each photo's own name. A design is checked unclipped: it is the only
  // thing telling two pieces apart, and clipping it off would list two
  // designs under one name.
  const tiles = photos.map((photo, index) => {
    const identifier = idAt(index)
    // Spaces tidied: a word chosen from the word pad's chips leaves one after
    // it, and "Seat cushion " + " velvet" queued "Seat cushion  velvet" (e2e,
    // 5 Dec). TikTok's name was right either way; the record was not.
    const words = `${name} ${photo.design}`.replace(/\s+/g, ' ').trim()
    const full = words ? `${identifier} ${words}` : identifier
    const valueName = variantValueName(identifier, words, nameMax)
    const tileProblems: Violation[] =
      name.trim() && photo.design.trim()
        ? validateVariantName(full, nameMax).map((p) => ({ ...p, message: `${identifier}: ${p.message}` }))
        : []
    // This photo's own quantity, checked as the shared stock was. Worded for
    // the box it is about: it says Qty, and neither style has a Stock box now.
    const qtyProblems: Violation[] =
      validateStock(parseQty(photo.qty)).length > 0
        ? [{ field: 'stock', message: `${identifier}: ${QTY_RULE}` }]
        : []
    return { identifier, words, full, valueName, problems: tileProblems, qtyProblems }
  })

  // The preview shows the longest name, the one most likely to be too long.
  const longest = tiles.reduce<(typeof tiles)[number] | null>(
    (a, t) => (a === null || t.full.length > a.full.length ? t : a),
    null,
  )
  const shownValueName = longest
    ? longest.problems.length > 0
      ? longest.full
      : longest.valueName
    : sampleValueName
  const shownProblems = longest && longest.problems.length > 0 ? longest.problems : variantProblems
  // Never a silent clip: the shared name that will be shortened says to what.
  const shownNote = longest
    ? longest.problems.length === 0 && longest.valueName !== longest.full
      ? `Buyers will see: “${longest.valueName}”`
      : null
    : buyerSeesNote(idAt(0), name, nameMax)

  /**
   * One square JPEG into the batch: a small copy for the tile, the full one
   * kept for the queue. False when the screen closed meanwhile.
   */
  /** Adds one square photo to the batch: its id, or null if the screen closed first. */
  async function addSquare(blob: Blob): Promise<number | null> {
    // Forty full-size images decoded in a grid is what makes a phone
    // reload the page mid-batch. The tile gets a small copy; the full
    // one waits, encoded, for the queue.
    let small: Blob | null = null
    try {
      // Not enhanced again: the full photo already was.
      small = await toSquareJpeg(blob, { target: PREVIEW_PX, quality: 0.7, enhance: false })
    } catch {
      /* the full one will do for the tile */
    }
    const url = URL.createObjectURL(small ?? blob)
    if (!alive.current) {
      URL.revokeObjectURL(url)
      return null
    }
    urls.current.push(url)
    const photo: BulkPhoto = { id: nextId.current++, blob, url, small, design: '', qty: '1' }
    // Added as each one finishes, so forty photos show up one by one
    // rather than all at once after a long blank wait.
    setPhotos((prev) => [...prev, photo])
    return photo.id
  }

  /** Studio's in-app camera: each shot is already square. Its id, so a blurry one can be removed. */
  const addShot = useCallback(async (blob: Blob) => {
    setError('')
    return addSquare(blob)
    // addSquare reads only refs and setters, so this stays stable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  async function addFiles(files: FileList | null) {
    if (!files?.length) return
    setError('')
    const list = Array.from(files)
    const skipped: string[] = []
    setReading({ done: 0, total: list.length })
    try {
      for (const [index, file] of list.entries()) {
        setReading({ done: index + 1, total: list.length })
        try {
          // Same square-crop path as a live capture, so a gallery photo and a
          // camera shot reach TikTok identically.
          const blob = await toSquareJpeg(file)
          if ((await addSquare(blob)) === null) return
        } catch {
          skipped.push(file.name)
        }
      }
    } finally {
      if (alive.current) setReading(null)
    }
    // One message for all of them: one per file would leave only the last.
    if (skipped.length > 0 && alive.current) {
      setError(`Could not read ${skipped.join(', ')}. Skipped ${skipped.length === 1 ? 'it' : 'them'}.`)
    }
  }

  /**
   * The strip's one-step Undo. A photo removed from the strip keeps its
   * object URL until this Undo is replaced (or the screen closes), so it can
   * come back where it was, with the same identifier.
   */
  const setStripUndo = useCallback((u: StripUndo | null, restored = false) => {
    const prev = stripUndoRef.current
    if (prev?.kind === 'photo' && prev !== u && !restored) {
      URL.revokeObjectURL(prev.photo.url)
      urls.current = urls.current.filter((x) => x !== prev.photo.url)
    }
    stripUndoRef.current = u
    setStripUndoState(u)
  }, [])

  const stripTapped = useCallback(
    (id: number, before: string) => setStripUndo({ kind: 'design', id, design: before, active: id }),
    [setStripUndo],
  )

  /** Studio strip: remove the active photo, undoably. */
  const stripRemove = useCallback(
    (id: number) => {
      const list = photosRef.current
      const index = list.findIndex((p) => p.id === id)
      if (index < 0) return
      setStripUndo({ kind: 'photo', photo: list[index]!, index })
      setPhotos((prev) => prev.filter((p) => p.id !== id))
    },
    [setStripUndo],
  )

  // Stable, so a tile that did not change is not drawn again (60 photos).
  const setDesign = useCallback((id: number, design: string) => {
    setPhotos((prev) => prev.map((p) => (p.id === id ? { ...p, design } : p)))
  }, [])

  /** Studio: one photo's quantity, typed or stepped. */
  const setQty = useCallback((id: number, qty: string) => {
    setPhotos((prev) => prev.map((p) => (p.id === id ? { ...p, qty } : p)))
  }, [])

  /** Studio: make a photo the one being named; `focus` moves the keyboard to its box (inside the tap, for iOS). */
  const activate = useCallback((id: number, focus = false) => {
    setActiveId(id)
    if (focus) document.querySelector<HTMLInputElement>(`[data-bulk-design="${id}"]`)?.focus()
  }, [])

  const stripUndoNow = useCallback(() => {
    const u = stripUndoRef.current
    if (!u) return
    if (u.kind === 'design') {
      setDesign(u.id, u.design)
      setActiveId(u.active)
    } else {
      setPhotos((prev) => {
        if (prev.some((p) => p.id === u.photo.id)) return prev
        const next = prev.slice()
        next.splice(Math.min(u.index, next.length), 0, u.photo)
        return next
      })
      setActiveId(u.photo.id)
    }
    setStripUndo(null, true)
  }, [setDesign, setStripUndo])

  /** Enter in a design box: on to the next photo without a design. */
  const enterNext = useCallback(
    (id: number) => {
      const list = photosRef.current
      const at = list.findIndex((p) => p.id === id)
      if (at < 0) return
      let to: number | null = null
      for (let k = 1; k < list.length && to === null; k++) {
        const p = list[(at + k) % list.length]!
        if (!p.design.trim()) to = p.id
      }
      if (to === null && list.length > 1) to = list[(at + 1) % list.length]!.id
      if (to !== null) activate(to, true)
    },
    [activate],
  )

  function clearDetails() {
    setName('')
    setPrice('')
    // No shared stock to clear: each photo has its own quantity, and the old
    // shared figure is carried through untouched.
    // The currency is kept, as on the single form.
    unitCost.setCost('')
  }

  const problems: Violation[] = [
    ...variantProblems,
    ...(name.trim() ? [] : [{ field: 'variant_name', message: 'Variant name is required.' }]),
    ...tiles.flatMap((t) => t.problems),
    ...validatePrice(price),
    ...(costSupported ? validateCost(unitCost.cost) : []),
    // Each photo has its own quantity, in both styles.
    ...tiles.flatMap((t) => t.qtyProblems),
    ...(photos.length === 0 ? [{ field: 'photos', message: 'Add at least one photo.' }] : []),
  ]
  // Every reason List is greyed out, beside it. The empty grid is left out:
  // the buttons above already say what to do. Messages the preview box shows
  // are not repeated.
  const listProblems = [
    ...new Set(
      problems
        .filter((p) => p.field !== 'photos')
        .map((p) => p.message)
        .filter((m) => !shownProblems.some((s) => s.message === m)),
    ),
  ]

  async function saveAll() {
    if (saving.current) return
    if (problems.length > 0) {
      setError(problems[0]!.message)
      return
    }
    // A cost is saved in a currency someone chose: asked once per phone (Brien, 10 Dec).
    saving.current = true
    const costCurrency = costSupported && unitCost.cost.trim() ? await unitCost.confirmCurrency() : unitCost.currency
    if (!costCurrency) {
      saving.current = false
      return
    }
    setBusy(true)
    setError('')
    setNotice('')

    // What is on screen now is the batch, even if state moves on under it.
    const batch = photos.map((photo, index) => ({ photo, words: tiles[index]!.words }))
    let saved = 0
    let start = firstSeq
    let renumbered = false
    let failure = ''

    try {
      try {
        // The whole run, reserved together, so the other phone cannot be
        // given a number inside it. With no answer (no signal, an older
        // backend that reserves one number), the numbers shown are used, as
        // before.
        if (listing.listing_id && batch.length > 0) {
          // The reservation can take up to its 30 s timeout on a poor
          // connection. Without this the button just says "Listing…".
          setProgress(`Reserving ${range(firstSeq, batch.length)}…`)
          try {
            const fits = (r: { prefix: string; seq: number; last?: number }, n: number) =>
              r.prefix === prefix && typeof r.last === 'number' && r.last - r.seq + 1 >= n
            // The screen already holds the first number: the listing screen
            // reserved it for this phone (useIdentifierClaim). Asking for the
            // whole run from that number again was answered from the NEXT one,
            // so every batch came out one later than its tiles and blamed the
            // other phone (review, 29 Nov). So only the rest is reserved, and
            // a batch of one needs nothing more.
            const holdsFirst = heldSeq === firstSeq
            if (holdsFirst && batch.length === 1) {
              start = firstSeq
            } else if (holdsFirst) {
              const rest = await api.reserveIdentifier(listing.listing_id, prefix, firstSeq + 1, batch.length - 1)
              if (fits(rest, batch.length - 1) && rest.seq === firstSeq + 1) {
                start = firstSeq
              } else {
                // The other phone took a number straight after ours: the run
                // cannot follow on, so it is reserved whole, further up.
                const whole = await api.reserveIdentifier(listing.listing_id, prefix, firstSeq, batch.length)
                if (fits(whole, batch.length)) start = whole.seq
              }
            } else {
              const r = await api.reserveIdentifier(listing.listing_id, prefix, firstSeq, batch.length)
              if (fits(r, batch.length)) start = r.seq
            }
          } catch {
            /* the numbers shown stand */
          }
        }
        renumbered = start !== firstSeq
        if (renumbered) {
          setNotice(
            `${formatIdentifier(prefix, firstSeq)} was taken by the other phone, so these are ` +
              `${formatIdentifier(prefix, start)} to ${formatIdentifier(prefix, start + batch.length - 1)}. Label the boxes with these.`,
          )
        }

        for (const [index, { photo, words }] of batch.entries()) {
          const identifier = formatIdentifier(prefix, start + index)
          setProgress(`Saving ${identifier} — ${index + 1} of ${batch.length}`)

          // Upload each photo as we go rather than all at once: on a factory
          // connection a dozen parallel uploads is how you get a dozen timeouts.
          // Nothing is uploaded here. The blob goes to IndexedDB with the draft and
          // is encoded at push time, so a gallery added with no signal is not a
          // failure — it is just work waiting.

          const draft: Draft = {
            draft_id: crypto.randomUUID(),
            listing_id: listing.listing_id,
            stream_id: listing.listing_id,
            // Only set when a listing has filled up and its work moves to a new one.
            continues_from: null,
            // Sent after anything captured live on this listing meanwhile: a
            // piece the host is calling out now must not wait behind forty of
            // these (29 Nov audit).
            bulk: true,
            shop_id: shop.shop_id,
            identifier,
            // The listing's product title, carried for the record. It is the
            // listing's to set, not this form's.
            title: listing.product_name ?? shop.brand,
            // The shared name, plus this photo's design when it has one.
            variant_name: words,
            price,
            ...(costSupported && unitCost.cost.trim() ? { cost: unitCost.cost.trim(), cost_currency: costCurrency } : {}),
            // This photo's own quantity (Brien, 5 Dec; Classic too since 7 Dec).
            stock: parseQty(photo.qty),
            weight_kg: DEFAULT_WEIGHT_KG,
            dimensions: { ...DEFAULT_DIMENSIONS },
            include_dims_in_title: false,
            // The small preview: the queue shows a thumbnail, never the full image.
            image_preview: photo.url,
            tiktok_image_uri: null,
            tiktok_attribute_image_uri: null,
            status: 'queued',
            error: null,
            idempotency_key: crypto.randomUUID(),
            created_at: new Date(Date.now() + index).toISOString(),
          }
          await enqueue(draft, photo.blob, photo.small)
          saved += 1
        }
      } catch (cause) {
        // Most likely the phone's storage is full. What was queued stays
        // queued; the rest stay on screen so List saves only them.
        failure = cause instanceof Error ? cause.message : String(cause)
      } finally {
        setProgress('')
      }

      const savedIds = new Set(batch.slice(0, saved).map((b) => b.photo.id))
      if (alive.current) {
        // Only the photos. The details are kept for the next batch: in India
        // it is the same piece in another forty designs (29 Nov). "Clear
        // details" is there for when it is not.
        setPhotos((prev) => prev.filter((p) => !savedIds.has(p.id)))
        setStripUndo(null)
        if (failure) {
          setError(
            `Saved ${saved} of ${batch.length}. ${formatIdentifier(prefix, start + saved)} and later were not saved: ${failure}`,
          )
        }
      }

      const partial = saved < batch.length
      if (saved > 0) await onSaved(saved, renumbered, { partial })

      // Renumbered: stay open, so the new numbers are read before the boxes
      // are labelled.
      if (!partial && !renumbered && !embedded && alive.current) setOpen(false)
    } finally {
      saving.current = false
      if (alive.current) setBusy(false)
    }
  }

  if (!open) {
    return (
      <button
        onClick={() => setOpen(true)}
        className="w-full text-xs px-4 py-2.5 border border-dashed border-line3 rounded-xl text-muted hover:border-accent/50 hover:text-fg2 transition-colors"
      >
        Bulk add — same details, many photos
      </button>
    )
  }

  const pickDisabled = busy || reading !== null
  // Classic's "Photo removed. Undo": at the foot of the sheet, or under the
  // camera's strip while the camera is open (its "Remove it").
  const classicUndo =
    !studio && stripUndo?.kind === 'photo' ? (
      <div role="status" className="flex items-center gap-2">
        <p className="flex-1 min-w-0 text-xs text-muted">Photo removed.</p>
        <button
          type="button"
          onClick={stripUndoNow}
          disabled={busy}
          className="min-h-11 px-3 rounded-lg border border-line text-xs text-fg2 disabled:opacity-40"
        >
          Undo
        </button>
      </div>
    ) : null
  const overflow = roomLeft !== undefined && photos.length > roomLeft

  return (
    <div className="bg-raised border border-line2 rounded-xl p-4 space-y-4">
      <div className="flex items-center gap-2">
        <p className="text-xs text-muted font-medium uppercase tracking-wide flex-1 min-w-0">
          Bulk add — {photos.length === 0 ? 'pick photos' : `${photos.length} photos`}
        </p>
        {/* The details are kept between batches, so there needs to be a way
            to start the next product from blank. */}
        <button
          onClick={clearDetails}
          disabled={busy}
          className="min-h-11 shrink-0 text-xs text-muted underline underline-offset-3 hover:text-fg disabled:opacity-40"
        >
          Clear details
        </button>
        {/* Inside a sheet the sheet's own X closes it; two closes is one too many. */}
        {!embedded && (
          <button onClick={() => setOpen(false)} disabled={busy} className="min-h-11 shrink-0 text-xs text-faint hover:text-fg">
            Close
          </button>
        )}
      </div>

      {/* Studio: the general name first, then each photo with its own design
          and qty (Brien, 5 Dec: "We write the general description, then with
          every photo … the suffix and also qty"), so the name is never below
          the camera and the growing list. */}
      {studio && !WORDPAD_ON && (
        // The word pad is switched off (wordpad/flag.ts): a plain box.
        <label className="flex flex-col gap-1 text-xs text-muted">
          Variant name — shared by every photo
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Say it, or type it"
            aria-label="Variant name — shared by every photo"
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            className="w-full bg-sunken border border-line rounded-lg px-3 h-11 text-base text-fg outline-none focus:border-accent"
          />
        </label>
      )}
      {studio && WORDPAD_ON && (
        // Studio: the shared name with the word pad. No "same name as A13"
        // warning: each photo's identifier and design make its name unique.
        <Suspense
          fallback={
            <label className="flex flex-col gap-1 text-xs text-muted">
              Variant name — shared by every photo
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Say it, or type it"
                aria-label="Variant name — shared by every photo"
                className="w-full bg-sunken border border-line rounded-lg px-3 h-11 text-base text-fg outline-none focus:border-accent"
              />
            </label>
          }
        >
          <WordPadField
            identifier={idAt(0)}
            value={name}
            onChange={setName}
            earlier={earlier ?? NO_EARLIER}
            label="Variant name — shared by every photo"
            checkDuplicate={false}
            nameMax={nameMax}
            labelClassName="flex flex-col gap-1 text-xs text-muted"
            inputClassName="w-full bg-sunken border border-line rounded-lg px-3 h-11 text-base text-fg outline-none focus:border-accent"
          />
        </Suspense>
      )}

      {/* Classic: the name first too (7 Dec), in Classic's own box, so it is
          written before the shots and never below the growing list. */}
      {!studio && (
        <div className="flex flex-col gap-1">
          <label className="text-xs text-muted">Variant name — used for every photo</label>
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. Reactive Glaze Bowl"
            aria-label="Variant name — used for every photo"
            className="w-full bg-sunken border border-line rounded-lg px-3 py-2 text-sm text-fg outline-none focus:border-accent"
          />
        </div>
      )}

      {/* Two buttons, because one picker cannot be both. A multi-select
          picker on Android often skips the camera altogether, so "Choose
          photos" never offered one (Brien, 29 Nov). "Take photo" opens the
          in-app camera inside the sheet (Studio 5 Dec, Classic 7 Dec), which
          stays open for the whole batch; the phone's own camera (`capture`)
          is the fallback where there is no in-app one. A batch can be shot,
          picked, or both. */}
      <BulkCamera
        onShot={addShot}
        onChoose={() => fileRef.current?.click()}
        onFallback={() => shootRef.current?.click()}
        count={photos.length}
        thumbs={photos.slice(-CAMERA_THUMBS).map((p) => ({ id: p.id, url: p.url }))}
        onRemove={(id) => stripRemove(id)}
        identifierAt={idAt}
        onOpenChange={setCameraOpen}
        disabled={pickDisabled}
        undo={cameraOpen ? classicUndo : null}
      />
      <input
        ref={shootRef}
        type="file"
        accept="image/*"
        capture="environment"
        hidden
        data-testid="bulk-camera-input"
        onChange={(e) => {
          void addFiles(e.target.files)
          e.target.value = ''
        }}
      />
      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        multiple
        hidden
        onChange={(e) => {
          void addFiles(e.target.files)
          e.target.value = ''
        }}
      />

      {reading && (
        <p role="status" className="text-xs text-info">
          Reading photos {reading.done} of {reading.total}…
        </p>
      )}

      {photos.length > 0 && studio && (() => {
        // Studio: tap a photo (or its box) to name it; the design strip sits
        // in the grid after the row with that photo.
        const fallback = photos.find((p) => !p.design.trim()) ?? photos[0]!
        const active = photos.some((p) => p.id === activeId) ? activeId! : fallback.id
        // One photo a row (Brien, 5 Dec: each photo has its own design and
        // quantity), so the strip goes straight under the active one.
        const stripAfter = photos.findIndex((p) => p.id === active)
        return (
          <div className="grid grid-cols-1 gap-2">
            {/* One flat keyed list: the strip keeps key "strip" as it moves
                between rows, so React moves it rather than remounting it. */}
            {photos.flatMap((photo, index) => [
                <PhotoRow
                  key={photo.id}
                  photo={photo}
                  identifier={tiles[index]!.identifier}
                  active={photo.id === active}
                  flagged={tiles[index]!.problems.length > 0}
                  qtyFlagged={tiles[index]!.qtyProblems.length > 0}
                  busy={busy}
                  onActivate={activate}
                  onDesign={setDesign}
                  onQty={setQty}
                  onEnter={enterNext}
                  // With the strip gone (word pad off), each row removes its
                  // own photo, undoably, as the strip's Remove photo did.
                  onRemove={WORDPAD_ON ? undefined : stripRemove}
                />,
                WORDPAD_ON && index === stripAfter && (
                  <Suspense key="strip" fallback={null}>
                    <BulkStrip
                      name={name}
                      tiles={photos.map((p, i) => ({ id: p.id, identifier: tiles[i]!.identifier, design: p.design }))}
                      activeId={active}
                      earlier={earlier ?? NO_EARLIER}
                      tab={designTab}
                      busy={busy}
                      onActive={activate}
                      onDesign={setDesign}
                      onTab={setDesignTab}
                      onRemove={stripRemove}
                      auto={stripAuto}
                      onAuto={setStripAuto}
                      canUndo={stripUndo !== null}
                      onTapped={stripTapped}
                      onUndo={stripUndoNow}
                      follow={!cameraOpen}
                    />
                  </Suspense>
                ),
            ])}
          </div>
        )
      })()}

      {photos.length > 0 && !studio && (
        // Classic (7 Dec): one row per photo, its design and its quantity
        // beside it, as Studio. One across on the iPad too: its sheet is
        // ~650 px, and two across pushed the Qty stepper out of the row
        // (audit, 7 Dec). Every control 44 px.
        <div className="grid grid-cols-1 gap-2">
          {photos.map((photo, index) => (
            <PhotoRow
              key={photo.id}
              classic
              photo={photo}
              identifier={tiles[index]!.identifier}
              active={false}
              flagged={tiles[index]!.problems.length > 0}
              qtyFlagged={tiles[index]!.qtyProblems.length > 0}
              busy={busy}
              onActivate={activate}
              onDesign={setDesign}
              onQty={setQty}
              onEnter={enterNext}
              onRemove={stripRemove}
            />
          ))}
        </div>
      )}

      {/* Classic's Undo pinned to the foot of the sheet, not after the list:
          after ten rows it sat ~800 px below the view and was never seen
          (review, 7 Dec). With the camera open it sits under the camera's
          own strip instead (BulkCamera's undo). */}
      {!studio && !cameraOpen && stripUndo?.kind === 'photo' && (
        <div className="sticky bottom-0 z-10 -mx-4 px-4 py-1.5 border-t border-line2 bg-raised">{classicUndo}</div>
      )}

      {studio && !WORDPAD_ON && stripUndo?.kind === 'photo' && (
        <div role="status" className="flex items-center gap-2 px-1.5">
          <p className="flex-1 min-w-0 text-xs text-muted">Photo removed.</p>
          <button
            type="button"
            onClick={stripUndoNow}
            disabled={busy}
            className="min-h-11 px-3 rounded-[12px] border border-line text-xs font-semibold text-fg2 disabled:opacity-40"
          >
            Undo
          </button>
        </div>
      )}

      {overflow && (
        <p className="text-xs text-warn bg-warn-tint border border-warn-line rounded-lg px-3 py-2">
          Only {Math.max(0, roomLeft!)} fit on this listing. The other{' '}
          {photos.length - Math.max(0, roomLeft!)} will wait in the queue until you tap “Start continuation
          listing” there.
        </p>
      )}

      <div className="grid grid-cols-2 gap-2">
        <div className="flex flex-col gap-1">
          <label className="text-xs text-muted">Price (SGD)</label>
          <div className="relative">
            <input
              ref={priceInput}
              inputMode="decimal"
              value={price}
              onChange={(e) => setPrice(e.target.value)}
              placeholder="18.90"
              aria-label="Shared price in Singapore dollars"
              className={`w-full bg-sunken border border-line rounded-lg px-3 h-11 text-sm text-fg outline-none focus:border-accent${prevPrice ? ' placeholder:text-transparent' : ''}`}
              style={prevPrice && previous ? { paddingRight: fillPad(previous.price, price, priceWidth) } : undefined}
            />
            {prevPrice}
          </div>
        </div>
        {/* No shared stock: each photo asks for its own quantity, beside it. */}
      </div>

      {costSupported && (
        <div className="flex flex-col gap-1">
          <label className="text-xs text-muted">Cost each, optional (not sent to TikTok)</label>
          <CostField
            cost={unitCost.cost}
            onCost={unitCost.setCost}
            currency={unitCost.currency}
            onCurrency={unitCost.setCurrency}
            label="Cost each"
            inputRef={costInput}
            fill={prevCost && previous ? { button: prevCost, pad: fillPad(costHint(previous), unitCost.cost, costWidth) } : undefined}
          />
          <MixedCurrencyNote
            cost={unitCost.cost}
            currency={unitCost.currency}
            others={costCurrenciesHere}
            onSwitch={unitCost.setCurrency}
          />
        </div>
      )}
      {unitCost.currencyQuestion}

      <div className="bg-sunken rounded-lg px-3 py-2">
        <p className="text-xs text-faint mb-0.5">
          Buyer sees, {longest ? 'longest of them' : 'first of them'} — {shownValueName.length}/{nameMax} max
        </p>
        <p className="text-sm font-mono text-fg break-words no-inflate">{shownValueName}</p>
        {shownNote && (
          <p className="text-xs text-warn mt-1 break-words" data-testid="buyer-sees-note">
            {shownNote}
          </p>
        )}
        {shownProblems.map((p) => (
          <p key={p.message} className="text-xs text-warn mt-1">
            {p.message}
          </p>
        ))}
      </div>

      {progress && <p className="text-xs text-info">{progress}</p>}
      {error && <p className="text-xs text-bad">{error}</p>}
      {notice && (
        <p role="status" className="text-xs text-warn bg-warn-tint border border-warn-line rounded-lg px-3 py-2">
          {notice}
        </p>
      )}

      {listProblems.length > 0 && (
        <ul className="space-y-0.5" aria-label="Why List is not ready">
          {listProblems.map((m) => (
            <li key={m} className="text-xs text-warn">
              {m}
            </li>
          ))}
        </ul>
      )}

      <button
        onClick={saveAll}
        disabled={busy || reading !== null || problems.length > 0}
        className="w-full min-h-11 text-sm px-4 py-2.5 bg-accent hover:bg-accent-hover disabled:opacity-40 text-fg rounded-lg transition-colors"
      >
        {busy ? 'Listing…' : photos.length > 0 ? `List ${photos.length} — ${range(firstSeq, photos.length)}` : 'List'}
      </button>
      {/* Studio: room for the shared name above the word pad while it is open. */}
      {studio && WORDPAD_ON && <div aria-hidden="true" className="wp-sheet-spacer" />}
    </div>
  )
}

/**
 * One photo in the list: the photo, then its design and its quantity beside
 * it — "BRI7 · blue · Qty [−] 1 [+]" (Brien, 5 Dec). Every control is 44 px,
 * the touch floor, on a 320 px phone and in the iPad's sheet alike. Memoised,
 * so a word tapped for one photo draws that photo again, not sixty.
 *
 * Studio: the photo is the button that makes it the one being named.
 * Classic (7 Dec, "Apply all to classic view too"): the same row in Classic's
 * own look — a bordered rounded-xl card, rounded-lg boxes on Classic's sunken
 * fill at its text-sm — and the photo is only a picture, since Classic has no
 * design strip to aim. One component, so the two cannot drift.
 */
const PhotoRow = memo(function PhotoRow({
  classic = false,
  photo,
  identifier,
  active,
  flagged,
  qtyFlagged,
  busy,
  onActivate,
  onDesign,
  onQty,
  onEnter,
  onRemove,
}: {
  /** Classic's look; Studio's when false. */
  classic?: boolean
  photo: BulkPhoto
  identifier: string
  active: boolean
  flagged: boolean
  qtyFlagged: boolean
  busy: boolean
  onActivate: (id: number, focus?: boolean) => void
  onDesign: (id: number, design: string) => void
  onQty: (id: number, qty: string) => void
  onEnter: (id: number) => void
  /** Word pad off: the row's own remove (the strip had it before). */
  onRemove?: (id: number) => void
}) {
  const design = photo.design.trim()
  const n = parseQty(photo.qty)
  const step = (by: number) => {
    // From a blank or garbled box, either way starts again at 1: an operator
    // who clears the box and taps + for a single piece means 1, not 2.
    if (!Number.isFinite(n)) {
      onQty(photo.id, String(STOCK_MIN))
      return
    }
    onQty(photo.id, String(Math.min(STOCK_MAX, Math.max(STOCK_MIN, n + by))))
  }
  // Classic's boxes: its sunken fill, rounded-lg and text-sm, as its other fields.
  const box = classic ? 'h-11 bg-sunken rounded-lg text-sm' : 'h-11 bg-surface rounded-md text-base'
  const stepCls = classic
    ? 'w-11 h-11 shrink-0 rounded-lg bg-chip2 text-fg text-base leading-none disabled:opacity-40'
    : 'w-11 h-11 shrink-0 rounded-md bg-chip2 text-fg text-lg leading-none disabled:opacity-40'
  return (
    <div
      className={
        classic
          ? 'flex gap-2 min-w-0 rounded-xl border border-line2 p-1.5'
          : `flex gap-2 min-w-0 rounded-xl p-1.5 ${active ? 'bg-sunken' : ''}`
      }
      data-bulk-row={photo.id}
    >
      <div className="relative w-[4.5rem] sm:w-24 shrink-0 self-start">
        {classic ? (
          <img
            src={photo.url}
            alt=""
            decoding="async"
            className={`w-full aspect-square object-cover rounded-lg ${flagged || qtyFlagged ? 'ring-2 ring-warn' : ''}`}
          />
        ) : (
        <button
          type="button"
          onClick={() => onActivate(photo.id)}
          aria-pressed={active}
          aria-label={`Photo ${identifier}${design ? `: ${design}` : ''}. Name it.`}
          className={`block w-full rounded-lg ${active ? 'ring-2 ring-accent' : flagged || qtyFlagged ? 'ring-2 ring-warn' : ''}`}
        >
          <img src={photo.url} alt="" decoding="async" className="w-full aspect-square object-cover rounded-lg" />
        </button>
        )}
        <span className="pointer-events-none absolute bottom-0 left-0 right-0 text-[10px] text-center bg-scrim text-identifier font-mono rounded-b-lg">
          {identifier}
        </span>
      </div>
      <div className="flex-1 min-w-0 flex flex-col gap-1">
        <div className="flex items-center gap-1 min-w-0">
          <input
            value={photo.design}
            onChange={(e) => onDesign(photo.id, e.target.value)}
            onFocus={() => onActivate(photo.id)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                onEnter(photo.id)
              }
            }}
            disabled={busy}
            // "design (optional)" was cut to "design (optio" at 320 px in Classic.
            placeholder={classic ? 'design' : 'design (optional)'}
            aria-label={`Design for ${identifier}`}
            aria-invalid={flagged || undefined}
            data-bulk-design={photo.id}
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            className={`w-full min-w-0 ${box} border px-2 text-fg outline-none focus:border-accent ${
              flagged ? 'border-warn-line text-warn' : 'border-line'
            }`}
          />
          {onRemove && (
            // Beside the suffix, not on the photo: the photo is a button of
            // its own, and one tap must not land on two controls.
            <button
              type="button"
              onClick={() => onRemove(photo.id)}
              disabled={busy}
              aria-label={`Remove photo ${identifier}`}
              className={`w-11 h-11 shrink-0 ${classic ? 'rounded-lg' : 'rounded-md'} flex items-center justify-center text-muted hover:text-bad disabled:opacity-40`}
            >
              <Icon name="close" size={16} />
            </button>
          )}
        </div>
        <div className="flex items-center gap-1 min-w-0">
          <span className="text-xs text-muted shrink-0 pr-1">Qty</span>
          <button
            type="button"
            onClick={() => step(-1)}
            disabled={busy || (Number.isFinite(n) && n <= STOCK_MIN)}
            aria-label={`One fewer for ${identifier}`}
            className={stepCls}
          >
            −
          </button>
          <input
            value={photo.qty}
            onChange={(e) => onQty(photo.id, e.target.value)}
            onFocus={(e) => e.target.select()}
            inputMode="numeric"
            pattern="[0-9]*"
            disabled={busy}
            aria-label={`Qty for ${identifier}`}
            aria-invalid={qtyFlagged || undefined}
            data-bulk-qty={photo.id}
            autoComplete="off"
            className={`w-0 flex-1 min-w-11 max-w-20 ${box} border px-1 text-center text-fg outline-none focus:border-accent ${
              qtyFlagged ? 'border-warn-line text-warn' : 'border-line'
            }`}
          />
          <button
            type="button"
            onClick={() => step(1)}
            disabled={busy || (Number.isFinite(n) && n >= STOCK_MAX)}
            aria-label={`One more for ${identifier}`}
            className={stepCls}
          >
            +
          </button>
        </div>
      </div>
    </div>
  )
})
