import { useLayoutEffect, useState, type CSSProperties, type ReactNode } from 'react'
import { money, wholeMoney } from '../live-sales/liveSales'

/**
 * Studio's three stat tiles (Orders · Units · Net sales), sized to fit.
 *
 * Brien, 6 Dec, on an iPhone 15: Sales read "$29.…". The compact "$29.4k"
 * did not fit a third of a 393 px row at 26 px, and truncation hid the one
 * figure he opened the screen for. He asked for the actual amount, in the
 * same row ("do not move Sales to its own row, just calibrate the size").
 *
 * So each figure shrinks to its tile, never past it: the tile is a size
 * container and the figure's font is min(design size, tile width / (chars ×
 * FIT_EM)) — `.fit-figure` in index.css. FIT_EM is the widest per-character
 * advance any of the figure's faces gives: Doto 900 with no tracking is
 * ~0.6 em, the monospace fallback measured 0.602 em in the audit's Chromium,
 * and 0.62 leaves a few pixels' slack for sub-pixel rounding.
 *
 * Every figure's box is the same height whatever size its digits end up, so
 * the row does not jump when the number grows.
 */
export const FIT_EM = 0.62
/** Below this, cents make the figure too small to read at arm's length. */
export const MIN_CENTS_PX = 18

/** The font size a text of `chars` gets in `width` px, before the design cap. */
export function fittedPx(width: number, chars: number): number {
  return chars > 0 ? width / (chars * FIT_EM) : Infinity
}

/** Whether the exact amount, cents and all, can be shown at a readable size. */
export function centsFit(width: number, exact: string): boolean {
  return width > 0 && fittedPx(width, exact.length) >= MIN_CENTS_PX
}

/**
 * The inline style that tells `.fit-figure` how many characters to size for:
 * the text's own length, or more when a neighbour's figure is longer (Orders
 * and Units size together, so the two counts stay one size).
 */
export function fitStyle(text: string, chars = 0): CSSProperties {
  return { '--fit-chars': Math.max(1, text.length, chars) } as CSSProperties
}

const TILE = 'fit-tile bg-raised border border-line2 rounded-[20px] p-3 min-[400px]:p-3.5 min-w-0'

/**
 * The figure's text, with the cents (".55") in Geist Mono: at the sizes a
 * phone tile gives them, Doto's dotted full stop reads as its comma, and
 * "$29,412.55" looked like "$29,412,55". Geist Mono is no wider per character
 * than Doto, so the fit still holds.
 */
function figureText(text: string): ReactNode {
  const m = /^(.*)(\.\d{2})$/.exec(text)
  if (!m) return text
  return (
    <>
      {m[1]}
      <span className="fit-cents">{m[2]}</span>
    </>
  )
}

function Figure({ text, sr, chars }: { text: string; sr?: string; chars?: number }) {
  return (
    // The box is the design size whatever the digits come to, so a figure that
    // shrinks does not make its tile shorter than the other two.
    <span className="fit-box mt-1.5 flex items-end h-[26px] min-[400px]:h-[32px] overflow-hidden">
      <span
        className="fit-figure studio-pixel font-bold tabular-nums leading-none text-fg whitespace-nowrap"
        style={fitStyle(text, chars)}
      >
        {sr ? (
          <>
            <span aria-hidden="true">{figureText(text)}</span>
            <span className="sr-only">{sr}</span>
          </>
        ) : (
          figureText(text)
        )}
      </span>
    </span>
  )
}

/**
 * A plain tile: a label and a figure that fits. `chars` sizes it as if it held
 * that many characters, so neighbouring counts shrink together.
 */
export function StatTile({ label, value, chars }: { label: string; value: string; chars?: number }) {
  return (
    <div className={TILE}>
      <p className="text-xs text-muted truncate">{label}</p>
      <Figure text={value} chars={chars} />
    </div>
  )
}

/**
 * The width the figure has, live. 0 until measured (and in tests).
 *
 * A callback ref, not a ref object: the tile swaps between a <div> and a
 * <button> as the width decides, and an observer left on the element that was
 * swapped out reads 0 from it — which flipped the tile straight back, so a
 * figure with room for its cents showed whole dollars (caught by the audit).
 */
function useWidth(): [(el: HTMLElement | null) => void, number] {
  const [el, setEl] = useState<HTMLElement | null>(null)
  const [w, setW] = useState(0)
  useLayoutEffect(() => {
    if (!el) return
    const read = () => {
      if (el.isConnected) setW(el.clientWidth)
    }
    read()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(read)
    ro.observe(el)
    return () => ro.disconnect()
  }, [el])
  return [setEl, w]
}

/**
 * Net sales: the exact amount when cents fit at a readable size, otherwise
 * whole dollars ("$29,412", cents dropped, never rounded up) with a faint "¢"
 * by the label to say there is more, and a tap shows the cents (Brien: "or at least
 * when I click it, show me the full amount"). The exact figure is always the
 * title and the accessible name, so nothing depends on the tap.
 *
 * Where cents already fit (iPad) the tile is not a button: a control that
 * changes nothing when pressed is a bug here (CLAUDE.md).
 */
export function SalesTile({ label, amount }: { label: string; amount: number }) {
  const exact = money(amount)
  const whole = wholeMoney(amount)
  const [ref, width] = useWidth()
  const [showCents, setShowCents] = useState(false)
  const roomy = centsFit(width, exact)

  const inner = (body: ReactNode, cue = false) => (
    <div ref={ref} className="min-w-0">
      <p className="flex items-baseline gap-1 text-xs text-muted">
        <span className="truncate">{label}</span>
        {/* Says the tile has more to show; gone once the cents are showing. */}
        {cue && (
          <span aria-hidden="true" data-cents-cue className="shrink-0 text-faint">
            ¢
          </span>
        )}
      </p>
      {body}
    </div>
  )

  if (roomy || whole === exact) {
    return (
      <div className={TILE} title={exact} data-sales-tile="exact">
        {inner(<Figure text={exact} />)}
      </div>
    )
  }
  return (
    <button
      type="button"
      onClick={() => setShowCents((v) => !v)}
      aria-pressed={showCents}
      title={exact}
      data-sales-tile={showCents ? 'exact' : 'whole'}
      className={`${TILE} block w-full text-left`}
    >
      {inner(<Figure text={showCents ? exact : whole} sr={exact} />, !showCents)}
    </button>
  )
}
