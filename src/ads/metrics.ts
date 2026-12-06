/**
 * The Ads tab's sums, in one place so every tile and test uses the same maths.
 *
 * Every function returns null when the answer does not exist (no spend, no
 * sales) rather than 0 or Infinity: a tile showing "—" is honest, a ROAS of
 * Infinity is not.
 */

/** TikTok's "ROI": revenue ÷ spend. It is a ROAS, and is labelled as one. */
export function roas(spend: number, revenue: number): number | null {
  if (!(spend > 0) || !Number.isFinite(revenue)) return null
  return revenue / spend
}

/**
 * True Profit ROI: what the ads earned after the cost of the goods, per dollar
 * spent. (revenue × margin − spend) ÷ spend. A ROAS of 3 at a 30% margin is
 * −10%: the ads lose money while TikTok's ROI says 3.
 */
export function profitRoi(spend: number, revenue: number, margin: number): number | null {
  if (!(spend > 0) || !Number.isFinite(revenue) || !Number.isFinite(margin)) return null
  return (revenue * margin - spend) / spend
}

/**
 * Profit ROI across several shops, each at its own margin. Not an average of
 * margins: a shop that sells more weighs more.
 */
export function blendedProfitRoi(parts: { spend: number; revenue: number; margin: number }[]): number | null {
  const spend = parts.reduce((s, p) => s + p.spend, 0)
  if (!(spend > 0)) return null
  const gross = parts.reduce((s, p) => s + p.revenue * p.margin, 0)
  return (gross - spend) / spend
}

/**
 * Sales contribution: GMV Max revenue ÷ the shop's whole GMV, same period.
 *
 * GMV Max counts every sale of a promoted product, organic ones included, so
 * this is a share of sales FROM promoted products, not a share caused by ads.
 * Capped at 100%: the two figures come from different counts, and a share
 * above the whole is a counting mismatch, not a result.
 */
export function contribution(gmvMaxRevenue: number, shopGmv: number): number | null {
  if (!(shopGmv > 0) || !Number.isFinite(gmvMaxRevenue)) return null
  return Math.min(1, Math.max(0, gmvMaxRevenue / shopGmv))
}

/** How many whole days the balance lasts at an average daily spend. */
export function daysLeft(balance: number, dailySpend: number): number | null {
  if (!(dailySpend > 0) || !Number.isFinite(balance)) return null
  return Math.max(0, Math.floor(balance / dailySpend))
}

export const sgd = (v: number, dp = 0): string =>
  (v < 0 ? '-S$' : 'S$') +
  Math.abs(v).toLocaleString('en-SG', { minimumFractionDigits: dp, maximumFractionDigits: dp })

/** "S$1.2k" for a tile; the exact figure goes beside it for a screen reader. */
export const sgdShort = (v: number): string => {
  const a = Math.abs(v)
  const sign = v < 0 ? '-' : ''
  if (a < 999.5) return `${sign}S$${Math.round(a)}`
  if (a < 99_950) return `${sign}S$${(a / 1000).toFixed(1).replace(/\.0$/, '')}k`
  return `${sign}S$${Math.round(a / 1000)}k`
}

export const pct = (v: number | null): string => (v == null ? '—' : `${Math.round(v * 100)}%`)
export const times = (v: number | null): string => (v == null ? '—' : `${v.toFixed(1)}×`)
