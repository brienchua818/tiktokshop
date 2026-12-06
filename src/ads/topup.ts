/**
 * Topping up ad credit: ONLY on TikTok's website, never in the app.
 *
 * Paid inside the TikTok iOS app, top-ups and Promote go through Apple's
 * in-app purchase, which adds about 30%. On TikTok's web pages the same
 * credit is paid by card or PayPal at face value. So this app never takes a
 * payment itself, and only ever opens these two web pages, in a new browser
 * tab (Safari on an iPhone or iPad):
 *
 *   - the ad account's payment page, on ads.tiktok.com
 *   - Business Center (Finance > Payment management), on business.tiktok.com
 *
 * Never www.tiktok.com, tiktok.com, seller.tiktok.com/ulink, vm.tiktok.com or
 * an app scheme: those are universal links that the TikTok app claims on a
 * phone, and the payment would then happen inside it, with Apple's cut.
 * `isSafeTopUpUrl` is the check; `openTopUp` refuses anything it rejects.
 */
export const TOP_UP_PAGES = {
  account: {
    url: 'https://ads.tiktok.com/i18n/account/payment',
    label: 'Ad account payment page',
    hint: 'Adds credit to this shop’s ad account.',
  },
  business: {
    url: 'https://business.tiktok.com/',
    label: 'Business Center',
    hint: 'Then Finance › Payment management. For moving credit between shops.',
  },
} as const

export type TopUpPage = keyof typeof TOP_UP_PAGES

/** The only hosts a top-up may open. Exact names, no wildcards. */
export const TOP_UP_HOSTS: ReadonlySet<string> = new Set(['ads.tiktok.com', 'business.tiktok.com'])

export const APPLE_WARNING =
  'Pays on TikTok’s website by card or PayPal. Never top up or Promote inside the TikTok app — Apple adds about 30%.'

export function isSafeTopUpUrl(url: string): boolean {
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return false
  }
  if (u.protocol !== 'https:') return false
  if (u.username || u.password || u.port) return false
  return TOP_UP_HOSTS.has(u.hostname.toLowerCase())
}

/**
 * Open a top-up page in a new browser tab, cut off from this one.
 *
 * `noopener` so the TikTok page cannot reach back into the app; `_blank` so
 * an installed (home-screen) app hands it to Safari rather than navigating
 * away from itself. Returns false, and opens nothing, for any other URL.
 */
export function openTopUp(page: TopUpPage, open: typeof window.open = window.open.bind(window)): boolean {
  const url = TOP_UP_PAGES[page]?.url
  if (!url || !isSafeTopUpUrl(url)) return false
  open(url, '_blank', 'noopener,noreferrer')
  return true
}
