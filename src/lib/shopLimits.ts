import { MAX_SKUS_PROVEN, VALUE_NAME_PROVEN } from './tiktok-rules'

/**
 * The limits the backend last stated, kept on this phone (review, 6 Dec).
 *
 * The app deploys on push; the backend waits for a paste. So the phone must
 * never assume the 150 / 80 it would like: an older backend sends no
 * `value_name_max` and clips names at 50, and before the first listing read
 * (or offline) nothing has been stated at all. Without a stated figure the
 * phone uses the PROVEN ones (100 variations, 50 characters), so the
 * "Buyers will see" note can only ever over-warn, never miss a clip.
 *
 * The name length belongs to the shop; the variation cap to the listing (the
 * backend can hold one listing lower than its shop after an unclear refusal).
 * localStorage, per device, wrapped: private mode simply forgets.
 */
const NAME_KEY = 'tikshop.nameMax.'
const CAP_KEY = 'tikshop.maxSkus.'

function read(key: string): number | null {
  try {
    const n = Number(localStorage.getItem(key))
    return Number.isFinite(n) && n > 0 ? n : null
  } catch {
    return null
  }
}

function write(key: string, value: number): void {
  try {
    localStorage.setItem(key, String(value))
  } catch {
    /* no memory across reloads; the proven figures stand in */
  }
}

/** What a listing-state answer says, with the proven figures for anything it leaves out. */
export function statedLimits(state: { max_skus?: number | null; value_name_max?: number | null }): {
  maxSkus: number
  nameMax: number
} {
  return {
    maxSkus: state.max_skus && state.max_skus > 0 ? state.max_skus : MAX_SKUS_PROVEN,
    nameMax: state.value_name_max && state.value_name_max > 0 ? state.value_name_max : VALUE_NAME_PROVEN,
  }
}

/** Remember what the backend just stated, for the next time it has not answered yet. */
export function rememberLimits(shopId: string, listingId: string, limits: { maxSkus: number; nameMax: number }): void {
  if (shopId) write(NAME_KEY + shopId, limits.nameMax)
  if (listingId) write(CAP_KEY + listingId, limits.maxSkus)
}

/** The last stated limits for this shop and listing, or the proven figures. */
export function lastLimits(shopId: string, listingId: string): { maxSkus: number; nameMax: number } {
  return {
    maxSkus: (listingId && read(CAP_KEY + listingId)) || MAX_SKUS_PROVEN,
    nameMax: (shopId && read(NAME_KEY + shopId)) || VALUE_NAME_PROVEN,
  }
}
