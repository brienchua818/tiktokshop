/**
 * TikTok Shop's own listing constraints, for the Singapore market.
 *
 * These are transcribed from the Create Product API reference and its error
 * codes, not invented:
 *   https://partner.tiktokshop.com/docv2/page/create-product-202309
 *
 * They live here rather than scattered through the UI so there is one place to
 * correct when TikTok changes a rule, and so the same check runs client-side
 * (fast feedback) and server-side (the one that actually protects us).
 */

/**
 * Title length for Singapore is [25, 255]. Only DE, ES, FR, IE, IT, JP, UK and
 * US get the [1, 255] carve-out; "other regions" keep the 25-character floor.
 * A 16-character title like "Ceramic Mug Blue" is rejected by the API, so this
 * is a hard gate, not a style preference.
 */
export const TITLE_MIN = 25
export const TITLE_MAX = 255

/** seller_sku: 1–50 characters, "Text without spaces". Our A1/A2 scheme fits. */
export const SELLER_SKU_MAX = 50

/**
 * Letters allowed in a SKU prefix — the "A" in "A1", or "HZE" in "HZE1".
 *
 * Not a TikTok rule. `seller_sku` allows 50 characters, so this is our own
 * ceiling and it exists for a human reason: the prefix is spoken aloud on air
 * and read off a product by someone holding it, so it has to stay short enough
 * to say and to scan. Three letters is enough to encode a factory or a
 * category; more and the identifier stops being glanceable.
 *
 * The old app allowed exactly one letter. Three is the deliberate widening.
 */
export const PREFIX_MAX = 3

/** A prefix, once cleaned: one to three capital letters. */
const PREFIX_SHAPE = new RegExp(`^[A-Z]{1,${PREFIX_MAX}}$`)

/**
 * Clean a typed prefix into the only shape the scheme accepts.
 *
 * Applied on every keystroke rather than validated on submit, because a prefix
 * that silently refuses the fourth letter is self-explanatory, whereas an
 * error message appearing mid-livestream is not. Digits and punctuation are
 * dropped for the same reason: the sequence number is derived, so a digit in
 * the prefix could only ever be a mistake.
 */
export function cleanPrefix(raw: string): string {
  return raw
    .replace(/[^A-Za-z]/g, '')
    .toUpperCase()
    .slice(0, PREFIX_MAX)
}

/** Validate a prefix. Empty is a violation: every identifier needs one. */
export function validatePrefix(raw: string): Violation[] {
  const prefix = raw.trim().toUpperCase()
  if (prefix.length === 0) {
    return [{ field: 'prefix', message: 'A prefix is required — one to three letters.' }]
  }
  if (!PREFIX_SHAPE.test(prefix)) {
    return [
      {
        field: 'prefix',
        message: `Prefix must be one to three letters, no digits or spaces — "${raw}" is not.`,
      },
    ]
  }
  return []
}

/**
 * Variations per product, two numbers (owner's decision, 6 Dec: "Set it to 150").
 *
 * The docs give Singapore 100 (300 is US/UK/EU/JP/BR/MX only), and no listing
 * here has ever gone past it, so the app now TRIES up to 150. If TikTok
 * refuses a SKU past 100 for the count, the backend learns that shop's cap and
 * says so on `listingState.max_skus` and on the 409; every counter reads that
 * figure first and falls back to this. Mirrors Config.gs.
 */
export const MAX_SKUS_PER_PRODUCT = 150
/** The documented, always-used figure. */
export const MAX_SKUS_PROVEN = 100

/** TikTok accepts at most three sales-attribute types per product. */
export const MAX_SALES_ATTRIBUTE_TYPES = 3

/**
 * The sales-attribute type that carries variant photos.
 *
 * TikTok allows images on exactly one attribute type per product — "You can
 * attach images to only 1 type of sales attribute, which will serve as the
 * primary attribute for display. An image must be provided for each value of
 * the primary attribute." One attribute, one value per variation, one photo per
 * value is therefore the simplest shape that works, and it is what the buyer
 * sees as a gallery of photos to tap.
 *
 * It lives here beside the other TikTok facts because both the create path and
 * the append path need it, and importing between those two would be circular.
 */
export const VARIANT_ATTRIBUTE_NAME = 'Design'

/** `sales_attributes.name`: max 20 characters. */
export const ATTRIBUTE_NAME_MAX = 20

/**
 * `sales_attributes.value_name`, unique within the attribute: 80 tried (owner,
 * 6 Dec), 50 proven. A shop TikTok refused at 80 is told 50 on
 * `listingState.value_name_max`, and the backend retries such a push once at
 * 50 itself. Mirrors Config.gs.
 */
export const VALUE_NAME_MAX = 80
export const VALUE_NAME_PROVEN = 50

/** Inventory quantity range per SKU. */
export const STOCK_MIN = 1
export const STOCK_MAX = 99_999

/**
 * A Singapore local seller's price range, in SGD, to two decimal places:
 * "Singapore | 0.01 – 10,000" on TikTok's Product pricing page (doc
 * 67e1288d76cfee049d9af858). The backend holds the same two numbers in
 * Config.gs, and its validatePrice_ the same rules.
 */
export const PRICE_MIN = 0.01
export const PRICE_MAX = 10_000

/** Singapore is a SEA market, so the v2 (7-level) category tree is mandatory. */
export const CATEGORY_VERSION = 'v2'

/** Fixed for Singapore. TikTok rejects mismatched measurement systems. */
export const WEIGHT_UNIT = 'KILOGRAM'
export const DIMENSION_UNIT = 'CENTIMETER'
export const CURRENCY = 'SGD'

/**
 * Fixed package weight and dimensions.
 *
 * TikTok makes both mandatory on every product, but they do not vary enough
 * across a factory run to be worth typing 200 times — so they are declared
 * once here and never shown in the form.
 *
 * These are a SHIPPING declaration, not a measurement of the product. That is
 * why dimensions no longer appear in product titles: stating 10x10x10cm in a
 * title would advertise a size the product does not have.
 */
export const DEFAULT_WEIGHT_KG = '1'
export const DEFAULT_DIMENSIONS = { length: '10', width: '10', height: '10' } as const

/**
 * MAIN_IMAGE must land between 300x300 and 4000x4000.
 *
 * 1200, not the 1600 the scaffold picked as "the middle" (29 Nov audit). Every
 * push uploads this photo as base64 and resends it whole on a retry, and on
 * India's weak 4G uplink 1600 px cost several seconds a push. 1200 px is 56%
 * of the pixels, roughly half the bytes, still four times TikTok's minimum and
 * above its 600-800 px recommendation. Nothing downstream needs more: the
 * export reads photos through Drive thumbnails at 400 px.
 */
// 1080 (Brien, 30 Nov): the width most phones show a tapped photo at full
// screen, so buyers see no difference from 1200, and it is about a further
// 10-15% off every upload. Below about 800 px a full-screen photo goes soft.
export const IMAGE_TARGET_PX = 1080
export const IMAGE_MIN_PX = 300
export const IMAGE_MAX_PX = 4000

export interface Violation {
  field: string
  message: string
}

/**
 * Any character outside Latin-1 plus common punctuation. Catches Chinese —
 * which TikTok rejects outright in product names (error 12052262 "Chinese
 * characters are not supported in product name", 12052266 "contains
 * non-English characters") — and also emoji, which error 12052931 forbids.
 *
 * This is why the voice feature translates rather than transcribes: someone
 * may speak Mandarin, but the title that reaches TikTok must be English.
 */
const NON_LATIN = /[^\u0020-\u024F\u2018\u2019\u201C\u201D\u2013\u2014]/u

/** ASCII control characters, including DEL. Forbidden by 12052931. */
const CONTROL_CHARS = /[\u0000-\u001F\u007F]/

/** HTML entities such as &nbsp;. Forbidden by 12052931. */
const HTML_ENTITY = /&(?:[a-zA-Z][a-zA-Z0-9]{1,31}|#\d{1,7}|#[xX][0-9a-fA-F]{1,6});/

/** More than nine consecutive repeats, e.g. "aaaaaaaaaa". Forbidden by 12052931. */
const TEN_IN_A_ROW = /(.)\1{9,}/

/** At least one letter or digit — blocks symbol-only titles like "////". */
const HAS_ALPHANUMERIC = /[a-zA-Z0-9]/

/**
 * The character rules TikTok applies to any buyer-visible product text —
 * titles, but equally sales-attribute names and values, which error 12052243
 * and 12052245 police the same way.
 *
 * Length is deliberately NOT checked here. Every field has its own limits (a
 * title floors at 25 characters, a variant value name caps at 50), so mixing
 * them in would mean a variant name failing a rule that was never about it.
 *
 * @param label how the field should be named in the message, e.g. "Title"
 */
export function validateTextCharacters(
  raw: string,
  field: string,
  label: string,
): Violation[] {
  const violations: Violation[] = []
  const text = raw.trim()

  if (CONTROL_CHARS.test(text)) {
    violations.push({ field, message: `${label} contains control characters.` })
  }
  if (HTML_ENTITY.test(text)) {
    violations.push({
      field,
      message: `${label} contains an HTML entity such as &nbsp; — write the character itself.`,
    })
  }
  if (NON_LATIN.test(text)) {
    violations.push({
      field,
      message: `${label} must be English. TikTok rejects Chinese characters and emoji here.`,
    })
  }
  if (!HAS_ALPHANUMERIC.test(text)) {
    violations.push({ field, message: `${label} cannot be only symbols.` })
  }
  if (TEN_IN_A_ROW.test(text)) {
    violations.push({
      field,
      message: `${label} repeats one character more than nine times in a row.`,
    })
  }
  return violations
}

/**
 * Validate a product title against every rule TikTok enforces for Singapore.
 * Returns an empty array when the title is acceptable.
 */
export function validateTitle(raw: string): Violation[] {
  const violations: Violation[] = []
  const title = raw.trim()

  if (title.length === 0) {
    return [{ field: 'title', message: 'Title is required.' }]
  }
  if (title.length < TITLE_MIN) {
    violations.push({
      field: 'title',
      message: `Title must be at least ${TITLE_MIN} characters for Singapore — this is ${title.length}. TikTok rejects anything shorter.`,
    })
  }
  if (title.length > TITLE_MAX) {
    violations.push({
      field: 'title',
      message: `Title must be at most ${TITLE_MAX} characters — this is ${title.length}.`,
    })
  }
  violations.push(...validateTextCharacters(title, 'title', 'Title'))
  return violations
}

/** True when the title passes every rule. */
export function isTitleValid(title: string): boolean {
  return validateTitle(title).length === 0
}

/**
 * The buyer-visible name for a variation.
 *
 * Leads with the identifier on purpose. In a factory livestream the host says
 * "A7 is the blue one" and the buyer looks for A7 in the variant picker — the
 * identifier is the shared vocabulary of the whole broadcast, so burying it
 * would break the one interaction that matters.
 *
 * Truncated to `max` (the shop's limit; VALUE_NAME_MAX by default) at a word
 * boundary where one is available, because a name cut mid-word looks like a
 * bug to a buyer. Never silently: `buyerSeesNote` says what buyers will see
 * wherever a name is typed.
 */
export function variantValueName(
  identifier: string,
  variantName: string,
  max: number = VALUE_NAME_MAX,
): string {
  const limit = max > 0 ? max : VALUE_NAME_MAX
  const name = variantName.trim().replace(/\s+/g, ' ')
  const combined = name ? `${identifier} ${name}` : identifier
  if (combined.length <= limit) return combined

  const clipped = combined.slice(0, limit)
  const lastSpace = clipped.lastIndexOf(' ')
  // Only prefer the word boundary if it does not cost most of the name.
  return lastSpace > limit * 0.6 ? clipped.slice(0, lastSpace) : clipped.trimEnd()
}

/**
 * The short note shown under a name that will be shortened, or null when the
 * whole name fits. "Buyers will see: “A7 Hand Thrown …”" — so a clip is never
 * a surprise found later on TikTok.
 */
export function buyerSeesNote(
  identifier: string,
  variantName: string,
  max: number = VALUE_NAME_MAX,
): string | null {
  const name = variantName.trim().replace(/\s+/g, ' ')
  if (!name) return null
  const full = `${identifier} ${name}`
  const shown = variantValueName(identifier, variantName, max)
  return shown === full ? null : `Buyers will see: “${shown}”`
}

/**
 * The title for a continuation listing.
 *
 * A listing caps out (150 tried, 100 documented for Singapore), so a long factory run spills
 * into a second listing. That listing needs a product title, and the one thing
 * it must not need is for someone to invent one mid-broadcast — so it is
 * derived from the listing it continues.
 *
 * An existing "(2)" is incremented rather than stacked, because a 300-SKU run
 * produces a third listing and "Ceramic Run (2) (2)" is nobody's idea of a
 * product name.
 */
export function continuationTitle(parentTitle: string): string {
  const title = parentTitle.trim()
  const match = /^(.*?)\s*\((\d+)\)$/.exec(title)
  const base = match ? match[1]!.trim() : title
  const next = match ? Number.parseInt(match[2]!, 10) + 1 : 2
  const suffix = ` (${next})`

  // Trim the base rather than overflow: TikTok rejects anything past 255, and
  // losing the tail of a long title is better than losing the whole listing.
  const room = TITLE_MAX - suffix.length
  return `${base.length > room ? base.slice(0, room).trimEnd() : base}${suffix}`
}

/**
 * Validate a variant name — the buyer-visible name of one variation.
 *
 * Deliberately NOT `validateTitle`. A product title and a variant name are
 * different fields with different rules, and conflating them was a real bug:
 *
 *   - a title floors at 25 characters; a variant name has no minimum, so
 *     "Blue Mug" is perfectly valid and was being rejected;
 *   - a title caps at 255; a variant name caps at VALUE_NAME_MAX (80; 50 before 6 Dec).
 *
 * The character rules are shared, because TikTok polices them identically in
 * both places — 12052243 rejects Chinese in a sales-attribute name just as
 * 12052262 rejects it in a product name.
 */
export function validateVariantName(raw: string, max: number = VALUE_NAME_MAX): Violation[] {
  const limit = max > 0 ? max : VALUE_NAME_MAX
  const name = raw.trim()
  if (name.length === 0) {
    return [{ field: 'variant_name', message: 'Variant name is required.' }]
  }
  if (name.length > limit) {
    return [
      {
        field: 'variant_name',
        message: `Variant name must be at most ${limit} characters — this is ${name.length}.`,
      },
    ]
  }
  return validateTextCharacters(name, 'variant_name', 'Variant name')
}

/**
 * TikTok requires seller_sku to carry no spaces. Our identifiers ("A1") never
 * do, but a hand-edited one might.
 */
export function validateSellerSku(raw: string): Violation[] {
  const sku = raw.trim()
  if (sku.length === 0) {
    return [{ field: 'seller_sku', message: 'SKU identifier is required.' }]
  }
  if (sku.length > SELLER_SKU_MAX) {
    return [
      { field: 'seller_sku', message: `SKU identifier must be at most ${SELLER_SKU_MAX} characters.` },
    ]
  }
  if (/\s/.test(sku)) {
    return [{ field: 'seller_sku', message: 'SKU identifier cannot contain spaces.' }]
  }
  return []
}

/**
 * Price must be a decimal with at most two places, inside TikTok's range for
 * Singapore. The same rules, in the same order and the same words, as
 * validatePrice_ in apps-script/Product.gs; the two test files share a table.
 */
export function validatePrice(raw: string): Violation[] {
  const price = raw.trim()
  if (price.length === 0) {
    return [{ field: 'price', message: 'Price is required.' }]
  }
  if (!/^\d+(\.\d{1,2})?$/.test(price)) {
    return [{ field: 'price', message: 'Price must be a number with at most two decimal places.' }]
  }
  if (Number(price) < PRICE_MIN) {
    return [{ field: 'price', message: 'Price must be more than zero.' }]
  }
  if (Number(price) > PRICE_MAX) {
    return [
      {
        field: 'price',
        message: `Price must be at most ${PRICE_MAX.toLocaleString('en-US')} — TikTok’s ceiling for Singapore.`,
      },
    ]
  }
  return []
}

/**
 * The currencies a unit cost may be typed in: SGD, USD and, from 9 Dec, CNY
 * (Brien: "add another currency which would be the Chinese yuan"). The
 * purchase order and the Orders screen keep each apart, never converted; the
 * Profit tab converts to S$ (RATES in src/profit/calc.ts holds the rates).
 * The same list as COST_CURRENCIES in apps-script/Product.gs.
 */
export const COST_CURRENCIES = ['SGD', 'USD', 'CNY'] as const
export type CostCurrency = (typeof COST_CURRENCIES)[number]

/** How a cost in each currency is written: S$4.20, US$3.00, CN¥21.84. */
export const COST_SYMBOL: Record<CostCurrency, string> = { SGD: 'S$', USD: 'US$', CNY: 'CN¥' }

/**
 * A recorded currency read as the backend reads it: "usd" or " cny " typed
 * by hand in the Sheet is that currency (costIndex_ upper-cases), and
 * anything else, blank included, is SGD.
 */
export function costCurrencyOf(currency: string | null | undefined): CostCurrency {
  const c = String(currency ?? '').trim().toUpperCase()
  return (COST_CURRENCIES as readonly string[]).includes(c) ? (c as CostCurrency) : 'SGD'
}
export const COST_MAX = 100000

/**
 * A unit cost is optional: blank is fine. When given, a decimal with at most
 * two places, not negative. The same rules and words as validateCost_ in
 * apps-script/Product.gs.
 */
export function validateCost(raw: string): Violation[] {
  const cost = raw.trim()
  if (cost.length === 0) return []
  if (/^-\s*\d/.test(cost)) return [{ field: 'cost', message: 'Cost cannot be negative.' }]
  if (!/^\d+(\.\d{1,2})?$/.test(cost)) {
    return [{ field: 'cost', message: 'Cost must be a number with at most two decimal places.' }]
  }
  if (Number(cost) > COST_MAX) {
    return [{ field: 'cost', message: `Cost must be at most ${COST_MAX.toLocaleString('en-US')}.` }]
  }
  return []
}

export function validateStock(stock: number): Violation[] {
  if (!Number.isInteger(stock)) {
    return [{ field: 'stock', message: 'Stock must be a whole number.' }]
  }
  if (stock < STOCK_MIN || stock > STOCK_MAX) {
    return [
      { field: 'stock', message: `Stock must be between ${STOCK_MIN} and ${STOCK_MAX}.` },
    ]
  }
  return []
}

/**
 * Package weight is mandatory for every non-virtual product — error 12052181
 * "The package weight of the product can not be zero". The app it replaces has
 * no weight field at all, so it must be defaulting one silently.
 */
export function validateWeight(raw: string): Violation[] {
  const weight = raw.trim()
  if (weight.length === 0) {
    return [
      {
        field: 'weight_kg',
        message: 'Package weight is required — TikTok rejects products without one.',
      },
    ]
  }
  if (!/^\d+(\.\d{1,3})?$/.test(weight) || Number(weight) <= 0) {
    return [{ field: 'weight_kg', message: 'Package weight must be more than zero, in kilograms.' }]
  }
  return []
}
