import type { Shop, Listing, ExtractedFields, SignedInUser } from '../types'
import { call, credentialEpoch, credentialsToSend, getIdToken, getSessionToken, hasLiveSession, ScriptError, setIdToken, setSessionToken, tokenNeedsRenewal } from './script-api'
import { onToken, promptSilently } from '../auth/google'
import type { WordPadConfig, WordPadModel, WordPadOp } from '../wordpad/logic'

/**
 * The app's backend, from the browser's point of view.
 *
 * Two servers sit behind this, split by what each one has that the other does
 * not:
 *
 *   - **Apps Script** holds the TikTok tokens, the Sheet, the allowlist and the
 *     Drive folders. Everything about listings, shops and people goes there.
 *   - **Netlify Functions** hold the Anthropic and Gemini API keys, and nothing
 *     else. Only the two AI calls go there.
 *
 * Both authenticate with the same Google ID token, and neither ever hands the
 * browser a TikTok credential. That separation is the whole point of the
 * rebuild: the app this replaces shipped a working API token inside its public
 * JavaScript.
 */

/** Re-exported so callers catch one error type regardless of which server answered. */
export { ScriptError as ApiError } from './script-api'

/** Netlify Functions base. Same origin, so no CORS and no preflight to worry about. */
const FN = '/api'

/**
 * Call a Netlify AI function.
 *
 * The ID token goes in the body rather than a header, for symmetry with the
 * Apps Script client — there are only two of these functions, and two
 * different conventions would be two things to remember.
 */
/** A Google token with less than this left is treated as expired: it would lapse in transit. */
const STILL_GOOD_S = 30

/**
 * A Google ID token good enough to send, renewing it first if it is not.
 *
 * These two functions verify the Google token directly; they have no session
 * of their own. A Google ID token lives ONE HOUR, and nothing renewed it once
 * past the sign-in screen: `onToken` and `promptSilently` were wired only into
 * SignIn.tsx. So an hour into every stream, AI name and Voice began refusing
 * with "Sign in with Google to continue." while the app showed the person
 * signed in for another thirteen hours — because the backend session, which is
 * what the rest of the app uses, was indeed still good.
 *
 * Two features silently stopping an hour in, on the two things somebody stands
 * in a factory using. So the token is checked before it is sent, and renewed
 * through Google's own silent prompt if it is short. That prompt is best
 * effort by design: it can decline. If it does, the message says which
 * features need the sign-in refreshed rather than claiming the person is
 * signed out.
 */
async function freshIdToken(): Promise<string> {
  if (!tokenNeedsRenewal()) {
    const current = getIdToken()
    if (current) return current
  }

  // Ask Google, then wait briefly for the credential to come back through
  // onToken. Short, because this sits in front of a control someone just
  // pressed: a slow renewal must not read as a slow AI.
  await promptSilently().catch(() => {})
  const renewed = await new Promise<string | null>((resolve) => {
    const stop = onToken((t) => {
      stop()
      clearTimeout(timer)
      resolve(t)
    })
    const timer = setTimeout(() => {
      stop()
      resolve(null)
    }, 4_000)
  })
  if (renewed) {
    setIdToken(renewed)
    return renewed
  }

  // Never send a token that has expired, or will before it arrives (29 Nov
  // audit): the function would only spend a Google round trip finding that
  // out and refuse anyway.
  const existing = getIdToken()
  if (existing && !tokenNeedsRenewal(STILL_GOOD_S)) return existing
  throw new ScriptError(
    401,
    'Google needs to check your sign-in again before AI name and Voice will work. Everything else is fine. Open More and sign out, then back in.',
    'GOOGLE_TOKEN_STALE',
  )
}

/**
 * How long an AI call may take before the phone gives up on it.
 *
 * It had no deadline at all (29 Nov audit): on weak 4G a stalled photo upload
 * held "Reading…" for a minute or more, and List with it. Above Netlify's own
 * function limit (26 s at most), so a slow model still gets its full turn and
 * only a stalled network is cut off. The AI name is optional; a timeout here
 * changes nothing, so it is always safe to try again.
 */
export const AI_TIMEOUT_MS = 30_000

/** One background renewal at a time, however many taps ask for it. */
let renewing: Promise<unknown> | null = null
function renewInBackground(): void {
  if (renewing) return
  renewing = freshIdToken()
    .catch(() => {})
    .finally(() => {
      renewing = null
    })
}

async function fn<T>(name: string, body: Record<string, unknown>): Promise<T> {
  // The app's own fourteen-hour session rides along. The function uses it
  // when the Google token is stale and Safari will not renew it quietly,
  // which stopped AI name and Voice an hour into every stream (29 Nov).
  const session = hasLiveSession() ? getSessionToken() : null
  let token: string | undefined
  if (session) {
    // With a live session the request never waits on Google (29 Nov audit).
    // Waiting cost a fixed 4 s on every tap after the first hour — Safari
    // declines the silent renewal, and nothing remembered that — for a token
    // the function did not need. The renewal is still tried, behind the call,
    // and the Google token goes along only while it is unexpired.
    if (tokenNeedsRenewal()) renewInBackground()
    const current = getIdToken()
    if (current && !tokenNeedsRenewal(STILL_GOOD_S)) token = current
  } else {
    token = await freshIdToken()
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), AI_TIMEOUT_MS)
  let response: Response
  let text: string
  try {
    response = await fetch(`${FN}/${name}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...body, ...(token ? { id_token: token } : {}), ...(session ? { session_token: session } : {}) }),
      signal: controller.signal,
    })
    // The body is read inside the deadline too: a reply whose headers arrive
    // and whose body then stalls is as stuck as one that never started.
    text = await response.text()
  } catch (cause) {
    if (controller.signal.aborted) {
      throw new ScriptError(
        0,
        `The AI gave no reply after ${Math.round(AI_TIMEOUT_MS / 1000)}s. Nothing was changed, so it is safe to try again.`,
        'TIMEOUT',
      )
    }
    throw new ScriptError(0, `No connection: ${(cause as Error).message}`)
  } finally {
    clearTimeout(timer)
  }

  let payload: Record<string, unknown>
  try {
    payload = text ? (JSON.parse(text) as Record<string, unknown>) : {}
  } catch {
    throw new ScriptError(response.status, `Unexpected response: ${text.slice(0, 200)}`)
  }

  if (!response.ok) {
    throw new ScriptError(
      response.status,
      (payload.error as string) ?? response.statusText,
      payload.code as string | number | undefined,
      payload,
    )
  }
  return payload as T
}

/** What a successful push reports back. */
/**
 * The team's style for the AI name (Studio): the identifier and the room
 * left beside it, the shared word list, and names to copy the pattern of.
 * Every field is optional and the function caps each again.
 */
export interface VariantStyle {
  identifier?: string
  /** Characters the name may use: 50 less the identifier and its space. */
  max_len?: number
  /** This listing's earlier names, newest first, identifiers off. */
  examples?: string[]
  /** Other names the team listed lately, newest first. */
  team_examples?: string[]
  vocab?: { tabs: { n: string; w: string[] }[]; sizes: string[] }
  /** What the field holds already. */
  typed?: string
}

export interface PushResult {
  mode: 'variation_added' | 'listing_created'
  listing_id: string
  product_id: string
  sku_id?: string | null
  variant_name?: string
  /** How many variations the listing now holds, and how many more it can take. */
  variations_now?: number
  remaining?: number
  /**
   * Present when TikTok has resent the product for review. Existing variations
   * stay live and buyable; the new one is not purchasable until it clears.
   */
  audit?: 'pending'
  /** True when this identifier was already a variation, so nothing was sent. */
  deduplicated?: boolean
  /** Where the photo was filed in Drive, under the creator's name. */
  photo_url?: string
  /**
   * True when `variant_name` (what buyers see) is shorter than what was typed:
   * past the shop's limit, or TikTok refused the longer name and the backend
   * retried at 50 (6 Dec). Absent from an older backend.
   */
  name_truncated?: boolean
  /** The name length the backend sent at for this push. */
  name_max?: number
}

/** One product on TikTok, as the stream picker shows it. */
export interface TikTokProduct {
  listing_id: string
  product_name: string
  /** Variations already on it — how full it is against the shop's cap. */
  sku_count: number
  /**
   * This shop's cap: 150 tried, or what TikTok taught the backend (6 Dec).
   * Absent from an older backend: MAX_SKUS_PROVEN then, as it was.
   */
  max_skus?: number
  status: string
  image: string
}

/** One variation as TikTok currently has it. */
export interface LiveVariant {
  identifier: string
  variant: string
  price: string
  status: string
  /** Listed outside this app — Seller Center or another tool. Shown, read-only. */
  external: boolean
  /**
   * The idempotency key of the push that recorded this row (29 Nov). Absent
   * from an older backend, where only the identifier can be matched.
   */
  push_key?: string
  /**
   * The cost typed for this variation and its currency (29 Nov). Absent from
   * an older backend; blank when no cost was typed.
   */
  cost?: string
  cost_currency?: string
  /** Net sales in SGD at the prices paid (29 Nov). Absent from an older backend. */
  sales?: number | null
  /** TikTok's own id, needed to remove it. Empty only for a never-seen pending row. */
  tiktok_sku_id: string
  /** TikTok's public picture of it — the thumbnail for a row this phone has no photo for. */
  image_url: string
  /** When this app recorded it (ISO), empty for a variation listed outside the app. */
  created_at: string
  /** Who pushed it, from the backend's row; empty for external. */
  created_by: string
  /**
   * What this variation IS, in one word, decided by the backend from BOTH
   * versions of the product TikTok serves.
   *
   *   live       — in the version buyers see. Buyable now.
   *   reviewing  — in the pending version only. TikTok has it, nobody can buy it.
   *   pending    — in neither, but TikTok issued an id when it was created.
   *   not_listed — in neither, and no id. No evidence TikTok ever took it.
   *   removed    — taken off, here or in Seller Centre.
   *
   * The screen reads this and nothing else. It replaces a pile of booleans
   * that could not tell "TikTok has heard of it" from "somebody can buy it",
   * which is why the app said Live while TikTok was still reviewing.
   */
  state: 'live' | 'reviewing' | 'pending' | 'not_listed' | 'removed'
  /** Can a buyer buy it right now. The only thing "Live" may be shown for. */
  buyable: boolean
  /** TikTok has it in some version. NOT the same as buyable. */
  on_tiktok: boolean
  /** Was live, then deleted — in Seller Center or here. Not a fault. */
  removed: boolean
  /** What is left, from the version buyers see. Null when nothing is buyable yet. */
  stock_available: number | null
  /**
   * How many were ever available: `stock_available + sold`, derived by the
   * backend and never stored.
   *
   * The stored figure was what the app asked for when the variation was first
   * listed, and nothing kept it current — so B137 read "1 left of 5 · 6 sold",
   * which cannot be true. Deriving it also makes a cancellation
   * self-correcting: TikTok returns the units, available rises, the total
   * rises with it, and the variation stops being sold out on its own.
   */
  stock_total: number | null
  /** Paid, but the buyer can still cancel alone. Committed, not yet revenue. */
  held: number | null
  /**
   * Units the buyer has been refunded for.
   *
   * No order status shows this: TikTok's own overview says a fully refunded
   * order lands in COMPLETED, and the line-item enum has no REFUNDED value at
   * all. It comes from the returns endpoint and overrides the order status.
   */
  refunded: number | null
  /** A return or refund request is open and undecided. */
  at_risk: number | null
  /** When it was taken off, ISO. Empty on rows removed before this was kept. */
  removed_at?: string
  /** Enough was recorded to put it back. */
  restorable?: boolean
  /**
   * Units sold, counted from order line items rather than derived from stock.
   *
   * `null` means orders have not been synced for this listing yet, which is a
   * different thing from zero and stays distinguishable on screen.
   */
  sold: number | null
  /**
   * Ordered then cancelled (unpaid too, from a backend that predates
   * `unpaid`). Shown separately, never netted off.
   */
  cancelled: number | null
  /**
   * Placed and not paid for yet. A backend that sends this has taken these
   * units OUT of `cancelled`; one pasted before it does not send it at all,
   * hence optional. `null` means orders have not been synced, as for `sold`.
   */
  unpaid?: number | null
}

/** A listing's live review state and stock, read back from TikTok. */
export interface ListingState {
  listing_id: string
  title: string
  /**
   * TikTok's own product status. `ACTIVATE` is live and buyable; `PENDING` is
   * under review, which is what every edit triggers; `FAILED` carries reasons.
   */
  product_status: string
  audit_reasons: string[]
  variations_on_tiktok: number
  /** How many have been removed, without carrying them. */
  removed_count?: number
  /**
   * What the removed variations sold (29 Nov), so the listing's totals keep
   * counting them. Absent from an older backend.
   */
  removed_totals?: { sold: number; cancelled: number; unpaid: number; sales: number; sales_known: boolean }
  /**
   * The backend stores a cost per variation (29 Nov). Absent from an older
   * backend, which would drop a cost without a word, so no cost box then.
   */
  cost_supported?: boolean
  /** The cost currencies this backend stores (9 Dec, with CNY). Absent from an older one: SGD and USD only. */
  cost_currencies?: string[]
  /** This shop's variation cap (150 tried, or learned from TikTok's refusal). */
  max_skus: number
  /**
   * This shop's value-name length (80 tried, 50 once TikTok refused longer).
   * Absent from an older backend, which clips at 50.
   */
  value_name_max?: number
  variants: LiveVariant[]
  checked_at: string
  /**
   * When this phone asked for the read, on this phone's clock — the clock
   * `pushed_at` is on. Set by the screen, not sent by the backend.
   */
  asked_at?: string
}

/**
 * A date and time range in Singapore time — the only timezone this app uses.
 *
 * Named DateWindow rather than Window because the latter is a DOM global, and
 * shadowing it in a module that other files import is the kind of thing that
 * compiles fine until someone types `window` and gets a date range.
 */
export interface DateWindow {
  from_date: string
  from_time: string
  to_date: string
  to_time: string
}

export interface SyncResult {
  orders: number
  items: number
  from: string
  to: string
}

/**
 * The six figures a purchase order shows, plus the four that explain them.
 *
 * `units` and `revenue` are the NET figures — what was kept. They keep their
 * old names because every screen already reads them, and they are assigned
 * from the same tally the export is built from rather than counted separately.
 *
 * Net is total minus EVERY other bucket, not just cancelled. A refunded or
 * held unit that appeared in neither column is a unit that vanished off the
 * screen, which is how "6 sold of 5" happened in the first place.
 */
export interface Tally {
  /** Everything a buyer put in a basket. */
  ordered_units: number
  ordered_value: number
  /** Kept. `units` and `revenue` are these two under their old names. */
  sold_units: number
  sold_value: number
  /** Cancelled or never paid for. TikTok returns these to stock. */
  cancelled_units: number
  cancelled_value: number
  /**
   * The not-paid-for-yet part of `cancelled_*`, from a backend that splits it
   * out. Optional: an older backend does not send it.
   */
  unpaid_units?: number
  unpaid_value?: number
  /** Bought, then given back. No order status can show this. */
  refunded_units: number
  refunded_value: number
  /** A return request is open and undecided. */
  at_risk_units: number
  at_risk_value: number
  /** Paid, inside the buyer's remorse window, cancellable by them alone. */
  held_units: number
  held_value: number
  /** A status this app does not recognise. Never counted as sold. */
  unknown_units: number
  unknown_value: number
}

/** One listing's takings inside the window. */
export interface ListingTotals extends Partial<Tally> {
  listing_id: string
  product_name: string
  order_count: number
  units: number
  /** Cancelled or unpaid — shown rather than dropped, so totals reconcile. */
  unsold_units: number
  revenue: number
  latest_order_sgt: string
  /**
   * The cancelled units by SKU, [[sku, units], ...], most first (Brien,
   * 10 Dec: "8 cancelled" names where). Awaiting payment is not in it.
   * Absent from an older backend.
   */
  cancelled_skus?: [string, number][]
  /**
   * What the units sold in the window cost us, from the cost typed on each
   * variation (29 Nov). Absent from an older backend, and for a listing with
   * no cost typed on any variation. `currency` 'mixed' means costs in more
   * than one of SGD, USD and CNY: `amount` is then the SGD part ONLY — they
   * are never added — and `amounts` (9 Dec; absent from an older backend)
   * carries every currency's part.
   * `units` = sold units in the window; `costed_units` = those with a cost.
   */
  cost_total?: {
    amount: number
    currency: 'SGD' | 'USD' | 'CNY' | 'mixed'
    amounts?: Partial<Record<'SGD' | 'USD' | 'CNY', number>>
    costed_units: number
    units: number
  }
  /**
   * Which factory the listing is for (9 Dec), from the shared Factories table:
   * its id listed there, else the "(X)" at the start of its title; otherwise
   * "Unassigned". Absent from a backend older than the factory export.
   */
  factory?: string
  /**
   * How it was placed. Factory trips (9 Dec): 'lock' and 'manual' are locked
   * onto the listing id; 'pinned' read through the trip the listing was
   * first met on; 'provisional' read through the active trip, not locked yet.
   * 'listing_id' and 'prefix' come from the old table (the fallback).
   */
  factory_via?: 'listing_id' | 'prefix' | 'lock' | 'manual' | 'pinned' | 'provisional' | ''
  /** Factory trips: the locked factory's stable id ('' when Unassigned). Absent from an older backend. */
  factory_id?: string
  /** The trip whose letter map placed it. */
  trip?: string
  lock?: LockState
  /** The title's letter disagrees with the lock: shown, never switched. */
  conflict?: FactoryConflict | null
  /** 'no_letter', 'letter_not_in_trip:<L>@<trip>' or 'no_active_trip'. */
  unassigned_reason?: string
}

/** Factory trips (docs/factory-trips.md): how a listing's factory is held. */
export type LockState = 'locked' | 'manual' | 'pinned' | 'unlocked'

export interface FactoryConflict {
  /** The title's letter now ('' for a clash imported from the Factories sheet). */
  letter: string
  says_factory_id: string
  says_factory: string
  source?: 'title' | 'sheet_edit'
}

/** Where the factory names came from, on an orderSummary answer. */
export interface FactorySource {
  /** Active factories in the table's order. */
  names: string[]
  /**
   * 'truth' when each listing's factory comes from its lock (factory trips);
   * 'sheet' or 'defaults' when the locks could not be read and the old
   * Factories table placed them (`locks: 'legacy'`).
   */
  source: 'truth' | 'sheet' | 'defaults'
  error?: string
  sheet_url?: string
  locks?: 'legacy'
  active_trip?: string
  active_trip_id?: string
}

/** One factory of the master Factory list. */
export interface FactoryRow {
  factory_id: string
  name: string
  pickup: string
  address: string
  contact: string
  phone: string
  active: boolean
  notes: string
  locked_count?: number
}

export interface TripLetter {
  letter: string
  factory_id: string
  factory: string
  /** False when the factory was made inactive after the trip was planned. */
  active: boolean
}

export interface Trip {
  trip_id: string
  name: string
  status: 'Active' | 'Draft' | 'Closed'
  activated_at: string
  activated_by: string
  closed_at: string
  created_at?: string
  notes: string
  /** The letters' hash, sent back as expect_version on a save. */
  version: string
  letters: TripLetter[]
  locked_count: number
  pinned_count: number
}

export interface TripConflict {
  listing_id: string
  title: string
  factory_id: string
  factory: string
  trip: string
  letter: string
  says_factory_id: string
  says_factory: string
  says_letter: string
  source: 'title' | 'sheet_edit'
}

/** The `factoryTrips` answer. `migrated` false: the old Factories table still decides. */
export interface FactoryTrips {
  source: 'truth' | 'legacy'
  migrated: boolean
  /** The trip tabs exist but cannot be read (a header renamed by hand): show `why`, never Migrate. */
  unreadable?: boolean
  why?: string
  factories: FactoryRow[]
  trips: Trip[]
  active_trip_id: string
  conflicts: TripConflict[]
  /** Pinned listings whose pin trip still lacks their letter: Unassigned until that letter is added. */
  waiting?: WaitingListing[]
  /** Letter changes seen on the Factories sheet, waiting for an admin (never applied by themselves). */
  sheet_letters?: SheetLetter[]
  view: { fingerprint_ok: boolean; last_written: string } | null
  warnings?: string[]
  sheet_url: string
  migration_trip: string
}

/** A listing pinned to a trip that does not have its letter (docs/factory-trips.md 3.3): Unassigned. */
export interface WaitingListing {
  listing_id: string
  title: string
  /** The title's letter ('' when it has none). */
  letter: string
  trip_id: string
  trip: string
  pinned_at: string
  reason: string
}

/** A letter re-pointed, switched off or (held back) added on the Factories sheet, waiting for an admin. */
export interface SheetLetter {
  trip_id: string
  trip: string
  letter: string
  from_factory_id: string
  from_factory: string
  /** '' when the sheet switched the letter off (`remove`). */
  to_factory: string
  remove: boolean
  /** A NEW letter held back because a closed trip (`seen_on`) maps it to the same factory; from_factory is ''. */
  added?: boolean
  seen_on?: string
  seen_at: string
}

/** One row of a listing's lock history (the ledger, append-only). */
export interface LockHistoryRow {
  factory_id: string
  factory: string
  trip: string
  letter: string
  source: string
  locked_at: string
  by: string
  note: string
}

/** One listing's factory, as `listingFactories` and `changeListingFactory` answer. */
export interface ListingFactory {
  listing_id: string
  state: LockState
  factory_id: string
  factory: string
  trip_id: string
  trip: string
  letter: string
  source: string
  locked_at: string
  by: string
  via: '' | 'lock' | 'manual' | 'pinned' | 'provisional'
  unassigned_reason: string
  conflict: FactoryConflict | null
  title?: string
  history?: LockHistoryRow[]
}

/** activateTrip's figures (dry run) or result. */
export interface TripSwitch {
  dry_run: boolean
  trip_id: string
  trip: string
  old_trip_id: string
  old_trip: string
  letters: { letter: string; factory_id: string; factory: string }[]
  locked: number
  pinned_to_old: number
  unlocked_with_letter: number
  locked_first?: number
  pinned_first?: number
  active_trip_id?: string
}

/** migrateFactoryTrips' answer (docs/factory-trips.md section 6). */
export interface TripMigration {
  dry_run: boolean
  ok: boolean
  factories_created: string[]
  factories_reused: string[]
  trip_id: string
  trip_created: boolean
  letters_added: string[]
  letters_conflicting: string[]
  activated: boolean
  active_other: string
  locks_added: number
  pins_added: number
  already_locked: number
  no_letter: number
  candidates: number
  verify_mismatches: { listing_id: string; lock: string; old_reader: string }[]
}

/**
 * Sales in one LIVE room over the last few hours (29 Nov). `room_id` is
 * TikTok's LIVE room the items were bought in; '' groups everything not
 * bought in a LIVE. Figures are sold (kept) only; `cancelled` includes unpaid.
 * Times are Singapore 'YYYY-MM-DD HH:mm'.
 */
export interface LiveRoom { room_id: string; sales: number; units: number; orders: number; cancelled: number; first_at: string; last_at: string; listings: { listing_id: string; units: number }[]; listers: string[] }
/**
 * Rooms newest first. `room_ids_seen` is false while TikTok sends no room ids
 * (or none were synced yet) — then `listing`, the asked-for listing over the
 * window whatever the room, is the figure to show.
 */
export interface LiveSales { rooms: LiveRoom[]; room_ids_seen: boolean; listing?: { listing_id: string; sales: number; units: number; orders: number; cancelled: number; first_at: string }; checked_at: string }

/** One listing's stock on TikTok (listingNames, 9 Dec). */
export interface ListingStock {
  listing_id: string
  /** Units left over every variation. */
  left: number
  variations: number
  /** Variations at or under `stock_low_at` (2), sold out included. */
  low: number
  out: number
}

/** One listing's outcome in a hideListings call. */
export interface HideListingResult {
  listing_id: string
  ok: boolean
  /** Already in the asked-for state: nothing was written. */
  unchanged?: boolean
  hidden_at?: string
  hidden_by?: string
  code?: string
  error?: string
}

export interface HideListingsResult {
  results: HideListingResult[]
  changed: number
  failed: number
}

export interface OrderSummary {
  from: string
  to: string
  listings: ListingTotals[]
  /** Distinct orders in the window — not the sum of the per-listing counts. */
  total_orders: number
  total_units: number
  total_revenue: number
  /**
   * The window's figures summed, so a screen never re-adds them itself.
   *
   * Optional because a backend pasted later than the app was deployed does not
   * send it. Read through `tallyOf` rather than dereferenced.
   */
  totals?: Partial<Tally>
  /** Present when each listing carries `factory` (backend of 9 Dec or later). */
  factories?: FactorySource
}

export interface VariationTotals extends Partial<Tally> {
  seller_sku: string
  variation: string
  units: number
  unsold_units: number
  revenue: number
  price: string
  /** The key the backend grouped this row on; what skuOrders is asked for. Backend of 9 Dec. */
  key?: string
  /** Net-sold units by the price each sold at, [[price, units], ...]. Backend of 9 Dec. */
  sold_prices?: [number, number][]
  /** The unit cost as typed, unconverted, or null when none. Backend of 9 Dec. */
  unit_cost?: number | null
  unit_cost_currency?: string
}

/** A buyer as TikTok's Get Order Detail returns them; masked fields arrive masked. Admins only. */
export interface OrderBuyer {
  name: string
  /**
   * TikTok display nickname (buyer_nickname): '' when TikTok sent it blank
   * (hidden), null when its reply had no such field at all (not sent).
   */
  username: string | null
  phone: string
}

/** One order behind a variation (skuOrders). */
export interface SkuOrder {
  order_id: string
  created_at_sgt: string
  created_epoch: number
  qty: number
  value: number
  /** TikTok's own status(es) on these lines. */
  status: string
  /** Units by where they ended up: sold, cancelled, awaiting payment, refunded, returning, on hold, unconfirmed. */
  outcomes: Record<string, number>
  buyer?: OrderBuyer
  /** Why there is no buyer for an admin: not looked up, or TikTok refused. */
  buyer_missing?: string
}

export interface SkuOrders {
  listing_id: string
  key: string
  orders: SkuOrder[]
  /** 'shown' for an admin; 'admins only' for anyone else (no buyer fields at all). */
  buyers: 'shown' | 'admins only'
}

export interface ListingOrders {
  listing_id: string
  from: string
  to: string
  variations: VariationTotals[]
  order_count: number
  total_units: number
  total_revenue: number
  /** The listing's figures summed. Optional for the same reason as above. */
  totals?: Partial<Tally>
}

export interface ExportRequest extends DateWindow {
  shop_id: string
  /** Empty or omitted means every listing with orders in the window. */
  listing_ids?: string[]
}

export interface ExportResult {
  url: string
  name: string
  /** Where in the shared drive it went, e.g. "Exports/2026/2026-09/2026-09-06". */
  folder?: string
  folder_url?: string
  /** Variation photos placed in the workbook, and those that fell back to a link. */
  photos_placed?: number
  photos_missing?: number
  /** Not fetched because the export stopped fetching photos to save the file in time. */
  photos_skipped?: number
  listings: number
  units: number
  revenue: number
}

/** One factory's file in an export batch (Factories.gs). */
export interface ExportJob {
  index: number
  factory: string
  listing_ids: string[]
  status: 'queued' | 'running' | 'done' | 'failed'
  attempts: number
  /** "Arawali - HOUZE - Purchase order 2026-12-03 to 2026-12-08.xlsx" */
  name: string
  /** The saved file, once done. */
  url: string
  error: string
  code: string
  elapsed_s: number | null
  photos_placed: number | null
  photos_missing: number | null
  photos_skipped: number | null
  listings: number | null
  units: number | null
  /** Listings first ordered after the press, put in this file when it was built. */
  listings_added?: number
  started_at: string
  finished_at: string
}

/** One "Export by factory" press: a job per factory, built one at a time on the backend. */
export interface ExportBatch {
  batch_id: string
  shop_id: string
  window: DateWindow
  requester: string
  created_at: string
  folder_url: string
  folder: string
  /** The batch's one check against TikTok, which every file's Summary carries. */
  reconciliation: { checked: number; missing: string[]; missing_count: number; units: number; error?: string } | null
  total: number
  done: number
  failed: number
  queued: number
  running: number
  finished: boolean
  jobs: ExportJob[]
  /** On queueing: factories asked for that had no listing in the window. */
  skipped?: string[]
  /** On a retry: the factories put back in the queue. */
  requeued?: string[]
}

/**
 * runNextExportJob's answer: 'ran' one job (`ok` says how it went), 'busy'
 * while another job is being built (by the backend's timer, or another
 * phone), 'empty' when nothing of this batch is left to build.
 */
export interface ExportStep {
  state: 'ran' | 'busy' | 'empty'
  batch: ExportBatch | null
  factory?: string
  ok?: boolean
}

/** Identity plus what the allowlist says this person may do. */
/** Where the data lives, served by the backend so no id is hardcoded here. */
export interface DriveLinks {
  sheet: string
  log: string
  exports: string
  photos: string
  root: string
}

/** One row of the allowlist, as the Users screen shows it. */
export interface UserRow {
  email: string
  name: string
  role: string
  first_seen: string
  last_seen: string
  approved_by: string
  note: string
}

export type Me = SignedInUser & {
  role: string
  approved: boolean
  admin: boolean
  links?: DriveLinks
  /** A session this backend issued, good for a working day. Stored by `me()`. */
  session_token?: string
  session_expires_at?: string
  /**
   * The shops, for anyone approved to see them. Sent with whoami so a first
   * sign-in is one round trip, not whoami THEN shops. Absent from a backend
   * older than this field, and the app then asks for them separately.
   */
  shops?: Shop[]
}

/**
 * Retry a read that gates the app.
 *
 * Apps Script's own request latency is wildly variable, and none of it is ours.
 * Measured against the live deployment on 15 Sep, six consecutive `ping` calls
 * — an action that runs one statement and touches no Sheet, no Drive and no
 * network — came back in 1.1s, 1.2s, 1.9s, 2.3s, 8.0s and 15.6s. `whoami`, on
 * the path that returns before any Sheet is opened, hit 41s and 43s. So the
 * 25 second deadline is not too tight for the work; it is too tight for
 * Google, sometimes, at random.
 *
 * A client cannot make Apps Script faster. It can ask again, and the odds are
 * strongly on the next attempt being one of the fast ones — which is the
 * difference between Brien staring at a sign-in screen that will not sign him
 * in and the app simply opening a second later.
 *
 * Reads only. A write that times out may still have gone through, so asking
 * again could duplicate it; those belong to the offline queue and are
 * protected by an idempotency key instead.
 */
/**
 * When to ask a second time, and how long to wait in all.
 *
 * Opening the app waited up to 25 seconds per attempt, three attempts over —
 * 25 + 1 + 25 + 2 + 25 = 78s for ONE read, and sign-in ran two back to back.
 * That is Brien's one-minute sign-in.
 *
 * Measured against the live deployment on 23 Sep, `ping` answers in 1.5-2s
 * nearly every time and occasionally draws a spike of 11-31s — Google's, not
 * ours, and independent from one request to the next.
 *
 * The first fix abandoned an attempt at eight seconds and started again. The
 * speed check caught that it was wrong: it rescues a SPIKE, but on a backend
 * that is uniformly slow — every reply taking twenty seconds, which `whoami`
 * genuinely does on a bad day — it threw away answers that were about to
 * arrive, and a first sign-in never finished at all.
 *
 * So this HEDGES instead. At `hedgeMs` a second request is sent while the
 * first is kept alive, and whichever answers first wins:
 *
 *   normal            ~2s     one request, no hedge
 *   one spike         ~8s     the hedge lands while the first is stuck (was ~28s)
 *   uniformly slow    ~20s    the first still lands; nothing is thrown away
 *   backend down      51s     two attempts, then it says so (was 78s)
 *
 * The 51s assumes each request is one send. `call` itself re-sends in two
 * rare cases — a reply lost on Google's redirect, and a request that arrived
 * without its credential — and each re-send gets a fresh timeout, so a read
 * unlucky enough to hit those on a dead backend can take about 85s. Still
 * bounded, never a hang: every send has its own timer.
 *
 * Only for READS. A read changes nothing, so running it twice costs one extra
 * execution and nothing else — and only in the rare case it is already slow.
 * Writes never come through here.
 */
export interface ReadPlan {
  /**
   * Send a second, parallel request if the first has not answered by now.
   * `Infinity` sends none.
   */
  hedgeMs: number
  /** How long each attempt may take in all. */
  deadlineMs: number
  /** Attempts in total, each hedged. */
  attempts: number
}

/**
 * Wait as long as the backend can possibly run, and no less.
 *
 * Google ends an Apps Script run at six minutes. The export waited 240s and
 * the sync 180s, so on a big window (922 orders, 24 Sep) the phone gave up
 * while the backend was still working — and told the person to check before
 * repeating, about a job that might finish a minute later. Waiting past six
 * minutes buys nothing, because by then the run is over either way.
 */
export const LONGEST_RUN_MS = 370_000

export const LIGHT_READ: ReadPlan = { hedgeMs: 8_000, deadlineMs: 25_000, attempts: 2 }

/**
 * `listingState` reads TikTok twice — the live product and the one under
 * review — plus the Sheet and the sales index, so a healthy answer can take a
 * while on a big listing. It hedges later, so honest work is not doubled up.
 */
export const HEAVY_READ: ReadPlan = { hedgeMs: 20_000, deadlineMs: 40_000, attempts: 2 }

/**
 * A read nobody is waiting on: the listing screen asking again by itself.
 *
 * One request, no hedge, no second attempt. The hedge and the retry are there
 * for a person looking at a screen that will not answer. A timed read that is
 * slow is only late, and the next tick asks again; hedging it would double the
 * TikTok reads behind every slow tick, every twenty seconds, for as long as
 * the listing is open. The same 40 s deadline as HEAVY_READ, because it is the
 * same work on the backend.
 */
export const POLL_READ: ReadPlan = { hedgeMs: Infinity, deadlineMs: 40_000, attempts: 1 }

/**
 * "Did the push that timed out land anyway?" — asked by the queue, nobody
 * watching the clock but the SKUs behind it.
 *
 * HEAVY_READ's two hedged 40 s attempts held the listing's queue for up to
 * ~81 s after every timed-out push (3 Dec, India): one request, no hedge,
 * 20 s. If it cannot answer, the push is sent again under the same
 * idempotency key, which is the real safety — the backend dedupes it.
 */
export const LANDED_READ: ReadPlan = { hedgeMs: Infinity, deadlineMs: 20_000, attempts: 1 }

/** Refusals about the journey, not the person: the twin may still land. */
const TRIP_REFUSALS = new Set(['CREDENTIAL_LOST_IN_TRANSIT', 'GOOGLE_UNREACHABLE'])

/** One attempt: the first request, plus a hedge if it is slow. First success wins. */
function hedged<T>(read: (timeoutMs: number) => Promise<T>, plan: ReadPlan): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false
    let failures = 0
    let started = 0
    let lastError: unknown = null
    let refusal: unknown = null
    let hedgeTimer: ReturnType<typeof setTimeout> | null = null
    /** What each request still out was sent with, by launch number. */
    const outWith = new Map<number, { session: string | null; token: string | null }>()

    const done = (id: number, ok: boolean, value: unknown) => {
      const sentWith = outWith.get(id)
      outWith.delete(id)
      if (settled) return
      if (ok) {
        settled = true
        if (hedgeTimer) clearTimeout(hedgeTimer)
        resolve(value as T)
        return
      }
      failures++
      /**
       * A refusal is final at once — unless it is about the trip.
       *
       * Two 401s describe the TRIP, not the person: CREDENTIAL_LOST_IN_TRANSIT
       * ("your session is still good") and GOOGLE_UNREACHABLE. One of those on
       * the hedge used to fail a read the original request was about to
       * answer, so for those the twin still in flight is allowed to land, and
       * the refusal is reported only if it does not.
       *
       * Every other refusal is a verdict, final at once — with one exception.
       * The two requests do not always carry the same credential: a session in
       * its last minute is left off the later request, and a Google token can
       * be renewed between the two. A refusal of the CREDENTIAL (a 401) says
       * nothing about one it was not shown, so if a twin still out carries a
       * session or token the refused request lacked, the twin may land.
       *
       * Nothing else waits. A refusal of the PERSON (403: blocked, awaiting
       * approval) names the same account whatever it was sent with. And a twin
       * carrying only what the refused request already carried cannot do
       * better — the backend tries the session first, then the token.
       */
      if (value instanceof ScriptError && !value.isRetryable) {
        if (hedgeTimer) {
          clearTimeout(hedgeTimer)
          hedgeTimer = null
        }
        const twinCarriesMore =
          value.status === 401 &&
          [...outWith.values()].some(
            (w) =>
              (w.session !== null && w.session !== (sentWith?.session ?? null)) ||
              (w.token !== null && w.token !== (sentWith?.token ?? null)),
          )
        const verdict = !TRIP_REFUSALS.has(String(value.code ?? '')) && !twinCarriesMore
        if (verdict || failures >= started) {
          settled = true
          reject(value)
          return
        }
        refusal = value
        return
      }
      lastError = value
      // Failed before the hedge was due: send it NOW. Waiting out the rest of
      // `hedgeMs` after a fast 5xx would make the quick failure the slow one.
      if (hedgeTimer) {
        clearTimeout(hedgeTimer)
        hedgeTimer = null
        launch(plan.deadlineMs)
        return
      }
      // Only give up once every request that was started has failed. A
      // refusal among them is the more useful thing to say, and is final.
      if (failures >= started) {
        settled = true
        reject(refusal ?? lastError)
      }
    }

    const launch = (timeoutMs: number) => {
      const id = started++
      outWith.set(id, credentialsToSend())
      read(timeoutMs).then(
        (v) => done(id, true, v),
        (e: unknown) => done(id, false, e),
      )
    }

    launch(plan.deadlineMs)
    // No hedge is said with Infinity, and setTimeout reads Infinity as zero:
    // without this the "never" plan would hedge at once.
    if (!Number.isFinite(plan.hedgeMs)) return
    hedgeTimer = setTimeout(() => {
      hedgeTimer = null
      if (settled) return
      launch(Math.max(1_000, plan.deadlineMs - plan.hedgeMs))
      // If the first already failed while we waited, the hedge is now the
      // only one in flight and its outcome decides.
    }, plan.hedgeMs)
  })
}

export async function retryRead<T>(
  read: (timeoutMs: number) => Promise<T>,
  plan: ReadPlan = LIGHT_READ,
): Promise<T> {
  for (let n = 1; ; n++) {
    try {
      return await hedged(read, plan)
    } catch (e: unknown) {
      // A timeout or a 5xx is worth asking again. A 401 or a 403 is not, and
      // retrying only delays saying so.
      const retryable = e instanceof ScriptError ? e.isRetryable : true
      if (n >= plan.attempts || !retryable) throw e
      await new Promise((r) => setTimeout(r, n * 1_000))
    }
  }
}

/**
 * The person who asked signed out before the answer came.
 *
 * Since the app opens on what it remembered, Sign out can be tapped while the
 * background `whoami` is still running — for up to a minute on a bad day. Its
 * reply carries a fresh session for the person who asked, and applying it
 * signed them straight back in, on a phone that may have been handed to
 * somebody else. Such a reply is dropped, and callers ignore this error.
 */
export class SignedOutMeanwhile extends Error {
  constructor() {
    super('Signed out while this was being answered')
    this.name = 'SignedOutMeanwhile'
  }
}

/** Run `read`, and refuse its answer if a credential was thrown away meanwhile. */
async function forThisPerson<T>(read: () => Promise<T>): Promise<T> {
  const asked = credentialEpoch()
  let out: T
  try {
    out = await read()
  } catch (e) {
    // A refusal is theirs too. A dead-credential answer for the person who
    // signed out would otherwise sign out whoever signed in after them.
    if (credentialEpoch() !== asked) throw new SignedOutMeanwhile()
    throw e
  }
  if (credentialEpoch() !== asked) throw new SignedOutMeanwhile()
  return out
}

export const api = {
  /** Who the backend thinks you are, and whether you may act yet. */
  me: async () => {
    const me = await forThisPerson(() => retryRead((timeoutMs) => call<Me>('whoami', { timeoutMs })))
    // The Google token bought this; the session is what every later call
    // uses, so a phone is not sent back to sign in every hour.
    if (me.session_token) setSessionToken(me.session_token)
    return me
  },

  shops: () => forThisPerson(() => retryRead((timeoutMs) => call<Shop[]>('shops', { timeoutMs }))),

  listings: (shopId: string) =>
    retryRead((timeoutMs) => call<Listing[]>('listings', { body: { shop_id: shopId }, timeoutMs })),

  /**
   * TikTok's current names for the shop's listings.
   *
   * Asked for after the list has drawn, so a slow TikTok never holds up the
   * picker. A listing renamed in Seller Center kept its old name in the app
   * for good before this (Brien, 17 Oct). Not retried: it runs again the next
   * time the list opens, and the names on screen are correct, only older.
   *
   * `listingIds`: the top of the list as THIS phone shows it (9 Dec: each
   * phone keeps its own order), so the names and stock read are the ones on
   * this screen. An older backend ignores it and reads the newest.
   */
  listingNames: (shopId: string, listingIds: string[] = []) =>
    call<{
      names: { listing_id: string; product_name: string }[]
      /**
       * Stock per listing from the same TikTok reads (9 Dec, the list's "Low
       * stock" sort), for the listings at the top of the list. Absent from an
       * older backend.
       */
      stock?: ListingStock[]
      stock_low_at?: number
      checked_at: string
    }>('listingNames', {
      body: listingIds.length ? { shop_id: shopId, listing_ids: listingIds.join(',') } : { shop_id: shopId },
      timeoutMs: 45_000,
    }),

  /**
   * The shop's live products on TikTok, so a stream can be picked from a list.
   *
   * The alternative is reading a nineteen-digit id off Seller Center and
   * retyping it on a phone, in a factory — which is a transcription error
   * waiting to happen, against credentials that can simply ask.
   */
  tiktokProducts: (shopId: string, pageToken?: string) =>
    call<{ products: TikTokProduct[]; next_page_token: string }>('tiktokProducts', {
      body: { shop_id: shopId, ...(pageToken ? { page_token: pageToken } : {}) },
    }),

  /** `productName` is passed when the picker already knows it, saving a lookup. */
  addListing: (shopId: string, listingId: string, productName?: string) =>
    call<Listing>('addListing', {
      body: {
        shop_id: shopId,
        listing_id: listingId,
        ...(productName ? { product_name: productName } : {}),
      },
    }),

  /**
   * Variations already live on TikTok, used to continue the A1/A2 sequence.
   *
   * The shop id is unused — the backend resolves the shop from the listing —
   * but kept in the signature so callers do not have to know that, and so
   * adding it back later is not a change at every call site.
   */
  listedSkus: (_shopId: string, listingId: string) =>
    call<{ seller_sku: string | null; title: string | null }[]>('skus', {
      body: { listing_id: listingId },
    }),

  /**
   * What TikTok shows for this listing right now.
   *
   * The one call that answers "did it actually land, and is it live yet"
   * without opening Seller Center.
   *
   * `plan` is HEAVY_READ for a read somebody asked for — opening the listing,
   * the refresh button — and POLL_READ for the screen's own timer.
   */
  listingState: (listingId: string, plan: ReadPlan = HEAVY_READ) =>
    /**
     * Retried twice, not three times.
     *
     * Left out of `retryRead` at first because it has a refresh button behind
     * it — wrong: a failed refresh does not merely annoy, it makes the screen
     * hide nothing and count everything, so Brien's listing read 19 against a
     * listing carrying 3 (15 Sep, 7:13pm). This screen IS the listing during a
     * broadcast.
     *
     * Two attempts rather than three because each one waits 40 seconds, and a
     * third would mean over two minutes staring at a stale list mid-stream.
     * Two covers the random slow response, which is what this is; a genuinely
     * slow backend needs fixing, not asking again.
     */
    retryRead(
      (timeoutMs) => call<ListingState>('listingState', { body: { listing_id: listingId }, timeoutMs }),
      plan,
    ),

  /**
   * The variations taken off a listing. Asked for only when that tab is opened.
   *
   * They used to ride along with every refresh: 116 of them against 12 live on
   * Brien's 15 Sep stream, which was most of the payload and most of the
   * phone's work, on a screen that refreshes throughout a broadcast.
   */
  removedVariations: (listingId: string) =>
    call<{
      listing_id: string
      /** Every removal on this listing, so the screen can say what it is not showing. */
      total: number
      showing: number
      variants: LiveVariant[]
      checked_at: string
    }>('removedVariations', {
      body: { listing_id: listingId },
      timeoutMs: 40_000,
    }),

  /**
   * Put a removed variation back on the listing.
   *
   * Not an undelete — TikTok has none. It creates a new variation carrying the
   * same identifier, from what was recorded when it was listed, and is refused
   * if somebody has reused that identifier since.
   */
  restoreVariation: (listingId: string, identifier: string, stock: number) =>
    call<{ identifier: string; listing_id: string; stock: number; sku_id: string }>(
      'restoreVariation',
      { body: { listing_id: listingId, identifier, stock }, timeoutMs: 90_000 },
    ),

  /** Pull a window of orders down from TikTok into the Sheet. */
  syncOrders: (body: {
    shop_id: string
    from_date: string
    from_time: string
    to_date: string
    to_time: string
  }) => call<SyncResult>('syncOrders', { body, timeoutMs: LONGEST_RUN_MS }),

  /** Per-listing totals inside a date and time window. */
  /**
   * 60 seconds, not the 25 second default.
   *
   * The backend reads the WHOLE Order Items tab and filters it in memory, so
   * this read costs what the whole history costs, not what the chosen window
   * costs. It gets slower every stream. Brien saw the 25 second deadline fire
   * on 7 Sep, and that deadline was telling the truth: the request really had
   * not answered. Giving up on it and starting again only makes the backend do
   * the same expensive work twice.
   *
   * A wider deadline is the honest short-term answer, not the real one. The
   * real one is to stop reading the entire tab per request.
   */
  orderSummary: (shopId: string, w: DateWindow) =>
    call<OrderSummary>('orderSummary', { body: { shop_id: shopId, ...w }, timeoutMs: 60_000 }),

  /**
   * What each LIVE room has sold in the last `hours` (backend default 12, at
   * most 24), and — with a listing — that listing over the same window.
   *
   * A backend pasted before 29 Nov does not know the action and answers with
   * an unknown-action error; that throws here like any other refusal, so a
   * caller decides what an old backend means rather than this guessing.
   * Same whole-tab read as the summary, so the same deadline; the backend
   * caches the answer briefly, so polling it mid-broadcast is cheap.
   */
  liveSales: (shopId: string, listingId?: string, hours?: number) =>
    call<LiveSales>('liveSales', {
      body: {
        shop_id: shopId,
        ...(listingId ? { listing_id: listingId } : {}),
        ...(hours !== undefined ? { hours } : {}),
      },
      timeoutMs: 60_000,
    }),

  /** The variations behind one listing's total, in the same window. */
  /** Same whole-tab read as the summary, so the same deadline. */
  listingOrders: (listingId: string, w: DateWindow) =>
    call<ListingOrders>('listingOrders', { body: { listing_id: listingId, ...w }, timeoutMs: 60_000 }),

  /**
   * The orders behind one variation, read when its row is opened (9 Dec).
   * Buyer name, nickname and phone come back for admins only, fetched from
   * TikTok on this call and kept nowhere: not in storage, not in a log.
   */
  skuOrders: (listingId: string, skuKey: string, w: DateWindow) =>
    call<SkuOrders>('skuOrders', { body: { listing_id: listingId, sku_key: skuKey, ...w }, timeoutMs: 60_000 }),

  /**
   * Build the purchase order for a window and file it in Drive.
   *
   * Each factory sheet carries the cost typed for each variation, where one
   * was; there is no derived cost.
   */
  exportOrders: (body: ExportRequest) =>
    // Spread rather than passed straight through: an interface is not
    // assignable to Record<string, unknown>, because TypeScript cannot rule out
    // a subtype adding an incompatible field. Spreading produces the plain
    // object the call actually sends.
    call<ExportResult>('exportOrders', { body: { ...body }, timeoutMs: LONGEST_RUN_MS }),

  /**
   * One purchase order per factory (9 Dec). Queues a job per factory; the
   * backend checks the window against TikTok once for all of them. Slow
   * (that check pages TikTok), and a write: a timeout is an unknown outcome,
   * so the screen asks exportBatchStatus rather than queueing twice — and the
   * backend refuses a second batch for the same factory and window anyway.
   */
  queueFactoryExports: (body: DateWindow & { shop_id: string; factories: string[] }) =>
    call<ExportBatch>('queueFactoryExports', { body: { ...body }, timeoutMs: LONGEST_RUN_MS }),

  /** Build the next factory's file of the batch: one Apps Script run, up to six minutes. */
  runNextExportJob: (batchId: string) =>
    call<ExportStep>('runNextExportJob', { body: { batch_id: batchId }, timeoutMs: LONGEST_RUN_MS }),

  /** One batch, or the shop's latest worth showing. A read of one Script Property. */
  exportBatchStatus: (q: { batch_id?: string; shop_id?: string }) =>
    call<{ batch: ExportBatch | null }>('exportBatchStatus', { body: { ...q }, timeoutMs: 30_000 }),

  /** Failed jobs back in the queue; with `factories`, those named ("rebuild this one"). */
  retryExportJobs: (batchId: string, factories?: string[]) =>
    call<ExportBatch>('retryExportJobs', {
      body: { batch_id: batchId, ...(factories && factories.length ? { factories } : {}) },
      timeoutMs: 60_000,
    }),

  /**
   * Remove one variation from TikTok. Confirmed by the person first — this is
   * the one write in the app that takes something away from buyers.
   */
  removeVariation: (listingId: string, tiktokSkuId: string) =>
    call<{ removed: string; listing_id: string; variations_now: number; audit: 'pending' }>(
      'removeVariation',
      { body: { listing_id: listingId, tiktok_sku_id: tiktokSkuId }, timeoutMs: 90_000 },
    ),

  // ── Factory trips (docs/factory-trips.md) ───────────────────────────
  /** Factories, trips with their letter maps, conflicts. A read, for anyone. */
  factoryTrips: () => call<FactoryTrips>('factoryTrips', { timeoutMs: 60_000 }),

  /** Each listing's locked factory, conflict and history. A read. */
  listingFactories: (q: { listing_ids?: string[]; shop_id?: string }) =>
    call<{ source: 'truth' | 'legacy'; why?: string; active_trip_id?: string; active_trip?: string; listings: ListingFactory[] }>(
      'listingFactories',
      { body: { ...q }, timeoutMs: 60_000 },
    ),

  /** Add (no factory_id) or edit a factory. Admin. */
  saveFactory: (f: Partial<FactoryRow> & { name: string }) =>
    call<FactoryRow>('saveFactory', { body: { ...f }, timeoutMs: 60_000 }),

  /** Add (no trip_id) or edit a trip's name and letter map. Admin. */
  saveTrip: (t: { trip_id?: string; name: string; notes?: string; letters: { letter: string; factory_id: string }[]; expect_version?: string }) =>
    call<{ trip_id: string; name: string; status: string; version: string }>('saveTrip', { body: { ...t }, timeoutMs: 60_000 }),

  /** Set a trip active. `dry_run` answers the confirm sheet's figures and changes nothing. Admin. */
  activateTrip: (q: { trip_id: string; expect_active_trip_id: string; lock_previous: boolean; dry_run: boolean }) =>
    call<TripSwitch>('activateTrip', { body: { ...q }, timeoutMs: 120_000 }),

  /** Change a listing's factory: one manual row, logged. Admin. */
  changeListingFactory: (q: { listing_id: string; factory_id: string; expect_factory_id: string; note?: string }) =>
    call<ListingFactory>('changeListingFactory', { body: { ...q }, timeoutMs: 60_000 }),

  /** Lock these listings now. Admin. */
  lockListings: (listingIds: string[]) =>
    call<{ results: { listing_id: string; outcome: string }[]; locked: number; pinned: number }>('lockListings', {
      body: { listing_ids: listingIds },
      timeoutMs: 120_000,
    }),

  /** Today's Factories table becomes the first trip. Dry run unless dry_run is false. Admin. */
  migrateFactoryTrips: (dryRun: boolean) =>
    call<TripMigration>('migrateFactoryTrips', { body: { dry_run: dryRun }, timeoutMs: LONGEST_RUN_MS }),

  /** A letter change seen on the Factories sheet: apply it to its trip, or ignore it. Admin. */
  resolveSheetLetter: (q: { trip_id: string; letter: string; decision: 'apply' | 'ignore' }) =>
    call<{ applied: boolean; said: string }>('resolveSheetLetter', { body: { ...q }, timeoutMs: 60_000 }),

  /** Absorb any hand edit of the Factories tab, then rewrite it from the truth. Admin. */
  rebuildFactoriesView: () =>
    call<{ rows: number; imported: string[]; fingerprint: string }>('rebuildFactoriesView', { timeoutMs: 120_000 }),

  /** The allowlist. Admins only; the backend refuses everyone else with 403. */
  users: () => call<UserRow[]>('users'),

  /**
   * Approve, demote or block someone.
   *
   * POST-only on the backend on purpose, so there is exactly one way to change
   * a role and it cannot happen by following a link.
   */
  setRole: (email: string, role: string) =>
    call<{ email: string; role: string }>('setRole', {
      body: { email, role },
      timeoutMs: 45_000,
    }),

  /**
   * Change one variation's stock, and get back what TikTok then holds.
   *
   * A delta, not a total. TikTok's endpoint replaces the quantity, so the
   * backend reads the current level and writes the sum; sending "+10" rather
   * than "21" means two phones topping up mid-broadcast add ten each instead
   * of both writing the same stale figure.
   *
   * 90 seconds because it is read, write, re-read against TikTok — three
   * round trips, and a timeout leaves the outcome unknown rather than failed.
   */
  setStock: (body: {
    listing_id: string
    /** Ours. Empty for a variation added in Seller Center. */
    identifier: string
    /** TikTok's own id, which is the only handle a Seller Center row has. */
    tiktok_sku_id?: string
    /** Negative takes stock off. */
    delta?: number
    absolute?: number
    /**
     * With `absolute`: the number the screen showed. If TikTok holds anything
     * else by now, nothing is written and the refusal says what it holds.
     */
    expected_before?: number
    /**
     * One per tap, the same on every retry of that tap. The backend answers a
     * repeat from memory instead of adding the units again.
     */
    idempotency_key?: string
  }) =>
    call<{
      identifier: string
      tiktok_sku_id?: string
      before: number
      after: number
      requested: number
      /** This tap had already been carried out; nothing was written again. */
      deduplicated?: boolean
    }>('setStock', {
      body,
      timeoutMs: 90_000,
    }),

  /**
   * Change one variation's price, and get back what buyers now see.
   *
   * Absolute, with the price the screen showed: if Seller Center or another
   * phone has changed it since, nothing is written. 90 seconds for the same
   * reason as stock — read, write, re-read against TikTok — and a timeout is an
   * unknown outcome, never a failure.
   */
  setPrice: (body: {
    listing_id: string
    identifier: string
    tiktok_sku_id?: string
    /** Two decimals at most, 0.01 to 10,000. */
    price: string
    /** The price the screen showed. */
    expected_before?: string
  }) =>
    call<{
      identifier: string
      tiktok_sku_id?: string
      /** TikTok's live price before, and after: its figure, not the one asked for. */
      before: string
      after: string
      requested: string
      /**
       * The live price changed, but the listing's copy under review still shows
       * the old one. TikTok catches up; pushes meanwhile send the live price.
       */
      pending_price: boolean
      currency: string
      /** It already had this price, so nothing was sent. */
      unchanged?: boolean
    }>('setPrice', {
      body,
      timeoutMs: 90_000,
    }),

  /**
   * Set, change or clear the unit cost of a variation already listed (Brien,
   * 6 Dec). The cost is ours, for Orders and the purchase order: it is never
   * sent to TikTok, so this touches the SKUs tab and the Log and nothing else.
   *
   * Absolute, with the cost the screen showed: if another phone changed it
   * since, nothing is written (TS-CST-04). The same request again answers
   * `unchanged`, so a repeat is harmless. Every change is logged with who,
   * the variation, and old -> new with its currency.
   */
  setCost: (body: {
    listing_id: string
    identifier: string
    tiktok_sku_id?: string
    /** Blank clears it. Two decimals at most, 0 to 100,000. */
    cost: string
    /** Ignored when `cost` is blank. */
    cost_currency: 'SGD' | 'USD' | 'CNY'
    /** The cost the screen showed, '' for none. */
    expected_before?: string
    expected_currency?: string
  }) =>
    call<{
      identifier: string
      before_cost: string
      before_currency: string
      /** What is on record now, as typed; '' when cleared. */
      cost: string
      cost_currency: string
      /** It already had this cost, so nothing was written. */
      unchanged?: boolean
    }>('setCost', {
      body,
      timeoutMs: 45_000,
    }),

  /**
   * Several listings off the list at once, or back on it (9 Dec): one request,
   * a result per listing. Ids go as one comma-separated string. A listing
   * already in the asked-for state comes back `unchanged`, so a resend is
   * harmless. An older backend answers "unknown action"; the caller falls back
   * to `hideListing` one at a time.
   */
  hideListings: (listingIds: string[], hidden: boolean) =>
    call<HideListingsResult>('hideListings', {
      body: { listing_ids: listingIds.join(','), hidden: hidden ? 'true' : 'false' },
      timeoutMs: 60_000,
    }),

  /**
   * Take a listing off the Live Listing list, or put it back. The product,
   * its variations and its orders are untouched, on TikTok and in the sheet:
   * this only tidies the list (Brien, 29 Nov). Adding it again also puts it back.
   */
  hideListing: (listingId: string, hidden: boolean) =>
    call<{ listing_id: string; hidden_at: string; hidden_by: string }>('hideListing', {
      body: { listing_id: listingId, hidden: hidden ? 'true' : 'false' },
    }),

  /**
   * Claim the next identifier for a listing, so two phones cannot share one.
   *
   * Settled here rather than worked out on the phone, and settled BEFORE the
   * number is said on air: an identifier that changes after somebody has
   * called it out and written it on the box is worse than a collision, because
   * nobody finds out.
   */
  reserveIdentifier: (listingId: string, prefix: string, atLeast?: number, count?: number) =>
    call<{ identifier: string; prefix: string; seq: number; last?: number }>('reserveIdentifier', {
      // The number this phone would use on its own, so the backend's counter
      // can never hand out one this phone has already used offline. `count`
      // reserves a run of numbers together, for Bulk Add.
      body: {
        listing_id: listingId,
        prefix,
        ...(atLeast ? { at_least: atLeast } : {}),
        ...(count && count > 1 ? { count } : {}),
      },
      timeoutMs: 30_000,
    }),

  /**
   * The word pad's shared words and the team's next-word counts (WordPad.gs).
   * Asked for once a session, in the background: the pad works from this
   * phone's copy (or the suggested words) until it answers.
   */
  wordPad: () => call<{ config: WordPadConfig; model: WordPadModel }>('wordPad', { timeoutMs: 20_000 }),

  /**
   * Edits to the shared words, as intent ops the backend merges into what is
   * stored now. A resend of ops that already ran is ignored there, so a lost
   * reply is retried from the phone's queue on the next open.
   */
  wordPadEdit: (baseVersion: number, ops: readonly WordPadOp[]) =>
    call<{ config: WordPadConfig; applied: number; ignored: number[] }>('wordPadEdit', {
      body: { base_version: baseVersion, ops },
      timeoutMs: 30_000,
    }),

  /** Remaining product uploads for today, against the shop's daily cap. */
  listingAllowance: (shopId: string) =>
    call<{ used: number | null; cap: number; remaining: number | null }>('allowance', {
      body: { shop_id: shopId },
    }),

  /**
   * Add one SKU to a livestream.
   *
   * The photo travels with it as base64 rather than being uploaded separately.
   * The backend files it in Drive under the creator's name AND uploads it to
   * TikTok, and doing both in one call means there is no half-finished state to
   * reconcile when the connection drops between two of them.
   */
  pushDraft: (body: {
    shop_id: string
    /** Omit to start the stream's listing with this SKU as its first variation. */
    listing_id?: string
    /** The listing this one continues, when the previous filled up. */
    continues_from?: string
    identifier: string
    title: string
    variant_name: string | null
    price: string
    /** Unit cost and its currency; omitted when none was typed. */
    cost?: string
    cost_currency?: string
    stock: number
    weight_kg: string
    photo_base64?: string
    photo_mime?: string
    /**
     * Retired 29 Nov (one photo per product): the phone no longer sends it and
     * the backend no longer saves it. Kept optional so an older caller still
     * type-checks; a backend that receives one ignores it.
     */
    thumb_base64?: string
    tiktok_image_uri?: string
    idempotency_key: string
  }) => call<PushResult>('pushSku', { body, timeoutMs: 120_000 }),

  /**
   * Report this phone's recent upload trouble to the backend Log (one row per
   * batch, rate-limited there). Sent only after a request has got through.
   */
  clientLog: (entries: readonly object[]) =>
    call<{ ok: boolean; logged: number }>('clientLog', { body: { entries }, timeoutMs: 15_000 }),

  /**
   * Photo to variant name — the name of one variation within a listing.
   *
   * `productName` is the listing's own title, passed so the answer
   * distinguishes this piece rather than repeating what the listing says.
   */
  variantFromPhoto: (imageBase64: string, productName?: string, hint?: string, style?: VariantStyle) =>
    fn<{ variant_name: string; material: string | null; problems: string[] }>('ai-variant', {
      image_base64: imageBase64,
      image_mime: 'image/jpeg',
      product_name: productName,
      hint,
      // Studio only: the team's words and names, so the answer reads like the
      // team wrote it. An older function ignores it.
      ...(style ? { style } : {}),
    }),

  /** Recording to fields. Accepts English, Mandarin or both; returns English. */
  fieldsFromVoice: (audioBase64: string, audioMime: string) =>
    fn<
      ExtractedFields & {
        transcript_english: string
        unintelligible: boolean
        dropped: string[] | null
        /** The words said for the item, size included, as said (newer function only). */
        variant_spoken?: string | null
      }
    >('ai-voice', { audio_base64: audioBase64, audio_mime: audioMime }),
}
