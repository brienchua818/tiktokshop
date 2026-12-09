import type { Skin } from '../lib/skin'

/**
 * Who sees the Ads tab, and who may change anything on it.
 *
 * Brien's defaults (6 Dec): admins only, Studio only. Classic stays exactly as
 * it is for Sheerah, so the tab, its route and its code are absent there.
 *
 * Controls (on/off, budget, ROI target, top up) are for Brien at first. That
 * is implemented as the ADMIN ROLE, not as a list of email addresses in the
 * code: an address list here would be a second allowlist beside the Users
 * tab, and the two would drift. While Brien is the only admin this is the
 * same thing; once someone else is made admin they can change ads too, which
 * Brien should know before he promotes anyone.
 */
export function adsTabVisible({ flag, skin, admin }: { flag: boolean; skin: Skin; admin: boolean }): boolean {
  return flag === true && skin === 'studio' && admin === true
}

/** May this person turn campaigns on or off, change budgets, or top up. */
export function canControlAds(user: { admin?: boolean } | null | undefined): boolean {
  return user?.admin === true
}
