import { useSyncExternalStore } from 'react'

/**
 * The listing this phone is streaming on, per shop.
 *
 * The live sales pill in the header needs it, and the header sits above the
 * Listing tab rather than inside it, so the tab tells this store instead of
 * the two sharing props. Each phone streams on its own listing (India, 2-8
 * Dec: Ashleah on hers, Ela on another), so it is per device: localStorage,
 * never the Sheet. The LAST one opened, kept after the listing is closed, so
 * the pill keeps counting while somebody glances at Orders mid-stream.
 */
const PREFIX = 'tikshop.liveListing.'

const listeners = new Set<() => void>()
/** Read-through cache, so a render never touches localStorage twice. */
const cache = new Map<string, string>()

function read(shopId: string): string {
  if (cache.has(shopId)) return cache.get(shopId)!
  let value = ''
  try {
    value = localStorage.getItem(PREFIX + shopId) ?? ''
  } catch {
    // Private mode or blocked storage: no memory across reloads, nothing else.
  }
  cache.set(shopId, value)
  return value
}

/** The listing this phone last opened in this shop, or ''. */
export function liveListingOf(shopId: string): string {
  return shopId ? read(shopId) : ''
}

/**
 * Called when a listing is opened in the Listing tab. A no-op when it is the
 * one already remembered, so calling it on every render costs nothing.
 */
export function rememberLiveListing(shopId: string, listingId: string): void {
  if (!shopId || !listingId || read(shopId) === listingId) return
  cache.set(shopId, listingId)
  try {
    localStorage.setItem(PREFIX + shopId, listingId)
  } catch {
    // Kept for this session only.
  }
  for (const l of listeners) l()
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb)
  return () => listeners.delete(cb)
}

export function useLiveListing(shopId: string): string {
  return useSyncExternalStore(
    subscribe,
    () => liveListingOf(shopId),
    () => '',
  )
}

/** Tests only: forget the cache so a fresh localStorage is read again. */
export function resetLiveListingCache(): void {
  cache.clear()
}
