import { useEffect, useRef, useState } from 'react'
import { toSquareJpeg } from '../capture/camera'
import { formatIdentifier, parseIdentifier } from '../lib/identifiers'
import {
  validateVariantName,
  validateCost,
  validatePrice,
  validateStock,
  variantValueName,
  DEFAULT_WEIGHT_KG,
  DEFAULT_DIMENSIONS,
  VALUE_NAME_MAX,
} from '../lib/tiktok-rules'
import { enqueue } from '../offline/queue'
import { api } from '../lib/api'
import type { Draft, Listing, Shop } from '../types'
import Icon from '../ui/Icon'
import CostField, { useCost } from './CostField'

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
 * individually afterwards if a finish deserves its own name.
 */
export default function BulkAdd({
  shop,
  listing,
  startIdentifier,
  onSaved,
  costSupported = false,
}: {
  shop: Shop
  listing: Listing
  /** The next free identifier, e.g. "A5". Subsequent SKUs continue from it. */
  startIdentifier: string
  /** The backend says it stores costs. Without it, no cost box. */
  costSupported?: boolean
  /** After a save, with how many SKUs it numbered. */
  onSaved: (count: number, renumbered: boolean) => Promise<void>
}) {
  const [open, setOpen] = useState(false)
  const [photos, setPhotos] = useState<{ blob: Blob; url: string }[]>([])
  const [name, setName] = useState('')
  const [price, setPrice] = useState('')
  const unitCost = useCost()
  const [stock, setStock] = useState('')
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState('')
  const [error, setError] = useState('')
  // The batch was numbered from a later number than shown. Kept on screen.
  const [notice, setNotice] = useState('')
  const fileRef = useRef<HTMLInputElement | null>(null)
  const shootRef = useRef<HTMLInputElement | null>(null)
  const urls = useRef<string[]>([])

  // Object URLs are only freed on unmount, not per render — revoking one still
  // shown in the grid would blank the thumbnail.
  useEffect(
    () => () => {
      urls.current.forEach((u) => URL.revokeObjectURL(u))
    },
    [],
  )

  const parsed = parseIdentifier(startIdentifier)
  const prefix = parsed?.prefix ?? 'A'
  const firstSeq = parsed?.seq ?? 1

  // Preview against the first identifier: if the name is too long it will be
  // too long for every photo, so it is worth seeing before adding twelve.
  const sampleValueName = variantValueName(formatIdentifier(prefix, firstSeq), name)
  const variantProblems = name ? validateVariantName(sampleValueName) : []

  async function addFiles(files: FileList | null) {
    if (!files?.length) return
    setError('')
    const accepted: { blob: Blob; url: string }[] = []
    for (const file of Array.from(files)) {
      try {
        // Same square-crop path as a live capture, so a gallery photo and a
        // camera shot reach TikTok identically.
        const blob = await toSquareJpeg(file)
        const url = URL.createObjectURL(blob)
        urls.current.push(url)
        accepted.push({ blob, url })
      } catch {
        setError(`Could not read ${file.name}. Skipped it.`)
      }
    }
    setPhotos((prev) => [...prev, ...accepted])
  }

  function removePhoto(index: number) {
    setPhotos((prev) => prev.filter((_, i) => i !== index))
  }

  const problems = [
    ...variantProblems,
    ...(name.trim() ? [] : [{ field: 'variant_name', message: 'Variant name is required.' }]),
    ...validatePrice(price),
    ...(costSupported ? validateCost(unitCost.cost) : []),
    ...validateStock(Number.parseInt(stock, 10)),
    ...(photos.length === 0 ? [{ field: 'photos', message: 'Add at least one photo.' }] : []),
  ]

  async function saveAll() {
    if (problems.length > 0) {
      setError(problems[0]!.message)
      return
    }
    setBusy(true)
    setError('')
    setNotice('')

    // The whole run, reserved together, so the other phone cannot be given a
    // number inside it. With no answer (no signal, an older backend that
    // reserves one number), the numbers shown are used, as before.
    let start = firstSeq
    if (listing.listing_id && photos.length > 0) {
      try {
        const r = await api.reserveIdentifier(listing.listing_id, prefix, firstSeq, photos.length)
        if (r.prefix === prefix && typeof r.last === 'number' && r.last - r.seq + 1 >= photos.length) {
          start = r.seq
        }
      } catch {
        /* the numbers shown stand */
      }
    }
    const renumbered = start !== firstSeq
    if (renumbered) {
      setNotice(
        `${formatIdentifier(prefix, firstSeq)} was taken by the other phone, so these are ` +
          `${formatIdentifier(prefix, start)} to ${formatIdentifier(prefix, start + photos.length - 1)}. Label the boxes with these.`,
      )
    }

    let saved = 0
    for (const [index, photo] of photos.entries()) {
      const identifier = formatIdentifier(prefix, start + index)
      setProgress(`Saving ${identifier} — ${index + 1} of ${photos.length}`)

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
        shop_id: shop.shop_id,
        identifier,
        // The listing's product title, carried for the record. It is the
        // listing's to set, not this form's.
        title: listing.product_name ?? shop.brand,
        variant_name: name.trim(),
        price,
        ...(costSupported && unitCost.cost.trim() ? { cost: unitCost.cost.trim(), cost_currency: unitCost.currency } : {}),
        stock: Number.parseInt(stock, 10),
        weight_kg: DEFAULT_WEIGHT_KG,
        dimensions: { ...DEFAULT_DIMENSIONS },
        include_dims_in_title: false,
        image_preview: photo.url,
        tiktok_image_uri: null,
        tiktok_attribute_image_uri: null,
        status: 'queued',
        error: null,
        idempotency_key: crypto.randomUUID(),
        created_at: new Date(Date.now() + index).toISOString(),
      }
      await enqueue(draft, photo.blob)
      saved += 1
    }

    setProgress('')
    setBusy(false)
    await onSaved(saved, renumbered)

    if (saved === photos.length) {
      setPhotos([])
      setName('')
      setPrice('')
      setStock('')
      // The next batch is another product: its cost is not this one's.
      // The currency is kept, as on the single form.
      unitCost.setCost('')
      // Renumbered: stay open, so the new numbers are read before the boxes
      // are labelled.
      if (!renumbered) setOpen(false)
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

  return (
    <div className="bg-raised border border-line2 rounded-xl p-4 space-y-4">
      <div className="flex items-center gap-2">
        <p className="text-xs text-muted font-medium uppercase tracking-wide flex-1">
          Bulk add — {photos.length === 0 ? 'pick photos' : `${photos.length} photos`}
        </p>
        <button onClick={() => setOpen(false)} className="text-xs text-faint hover:text-fg">
          Close
        </button>
      </div>

      {/* Two buttons, because one picker cannot be both. A multi-select
          picker on Android often skips the camera altogether, so "Choose
          photos" never offered one (Brien, 29 Nov). "Take photo" opens the
          camera straight away (`capture`) and adds one shot each time, so a
          batch can be shot, picked, or both. */}
      <div className="grid grid-cols-2 gap-2">
        <button
          onClick={() => shootRef.current?.click()}
          className="min-h-11 text-xs px-3 py-2 bg-chip2 hover:bg-chip2 text-fg rounded-lg transition-colors"
        >
          Take photo
        </button>
        <button
          onClick={() => fileRef.current?.click()}
          className="min-h-11 text-xs px-3 py-2 bg-chip2 hover:bg-chip2 text-fg rounded-lg transition-colors"
        >
          Choose photos
        </button>
      </div>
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

      {photos.length > 0 && (
        <div className="grid grid-cols-4 gap-2">
          {photos.map((photo, index) => (
            <div key={photo.url} className="relative">
              <img src={photo.url} alt="" className="w-full aspect-square object-cover rounded-lg" />
              {/* The identifier each photo will get, so the mapping is visible
                  before committing a dozen SKUs. */}
              <span className="absolute bottom-0 left-0 right-0 text-[10px] text-center bg-scrim text-identifier font-mono rounded-b-lg">
                {formatIdentifier(prefix, firstSeq + index)}
              </span>
              <button
                onClick={() => removePhoto(index)}
                disabled={busy}
                className="absolute -top-1 -right-1 w-5 h-5 rounded-full bg-scrim text-fg2 hover:text-bad text-xs leading-none"
                aria-label="Remove photo"
              >
                <Icon name="close" size={14} />
              </button>
            </div>
          ))}
        </div>
      )}

      <div className="flex flex-col gap-1">
        <label className="text-xs text-muted">Variant name — used for every photo</label>
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="e.g. Reactive Glaze Bowl"
          className="w-full bg-sunken border border-line rounded-lg px-3 py-2 text-sm text-fg outline-none focus:border-accent"
        />
      </div>

      <div className="grid grid-cols-2 gap-2">
        <div className="flex flex-col gap-1">
          <label className="text-xs text-muted">Price (SGD)</label>
          <input
            inputMode="decimal"
            value={price}
            onChange={(e) => setPrice(e.target.value)}
            placeholder="18.90"
            className="w-full bg-sunken border border-line rounded-lg px-3 py-2 text-sm text-fg outline-none focus:border-accent"
          />
        </div>
        <div className="flex flex-col gap-1">
          <label className="text-xs text-muted">Stock, each</label>
          <input
            inputMode="numeric"
            value={stock}
            onChange={(e) => setStock(e.target.value)}
            placeholder="50"
            className="w-full bg-sunken border border-line rounded-lg px-3 py-2 text-sm text-fg outline-none focus:border-accent"
          />
        </div>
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
          />
        </div>
      )}

      <div className="bg-sunken rounded-lg px-3 py-2">
        <p className="text-xs text-faint mb-0.5">
          Buyer sees, first of them — {sampleValueName.length}/{VALUE_NAME_MAX} max
        </p>
        <p className="text-sm font-mono text-fg break-words no-inflate">{sampleValueName}</p>
        {variantProblems.map((p) => (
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

      <button
        onClick={saveAll}
        disabled={busy || problems.length > 0}
        className="w-full text-sm px-4 py-2.5 bg-accent hover:bg-accent-hover disabled:opacity-40 text-fg rounded-lg transition-colors"
      >
        {busy
          ? 'Listing…'
          : photos.length > 0
            ? `List ${photos.length} SKUs — ${formatIdentifier(prefix, firstSeq)} to ${formatIdentifier(prefix, firstSeq + photos.length - 1)}`
            : 'List'}
      </button>
    </div>
  )
}
