/**
 * Snap the page back to the screen's width when an iPad is turned (Brien, 4 Dec).
 *
 * "When I rotate from landscape to portrait, the app doesn't snap to its
 * correct size and width." iOS Safari keeps the scale it had in landscape
 * across a turn: 1194 px of layout shown in 834 px of glass, zoomed out, or
 * the reverse, zoomed in with the right side cut off. A person would pinch it
 * back, but pinch is locked on purpose (main.tsx), so the page stays wrong.
 *
 * Re-writing the viewport tag is the one thing Safari always answers by
 * working the viewport out again. So on a turn the tag is set to a slightly
 * different value for one frame (`shrink-to-fit=no` added or dropped; the
 * zoom lock, minimum-scale=1 and maximum-scale=1, is never touched) and then
 * put back exactly as it was, and any sideways scroll left over from the
 * wider layout is returned to the left edge. With minimum = maximum = 1 a
 * recalculated viewport can only land at scale 1.
 *
 * A turn is an orientationchange or screen.orientation change, or a change
 * in the LAYOUT width (documentElement.clientWidth). visualViewport.width is
 * deliberately not used: it is the layout width divided by the scale, so a
 * page stuck at the landscape scale after turning reads the same 1194 px as
 * before and would look like no turn at all, while a focus zoom alone would
 * look like one. The URL bar, the keyboard and scrolling change only the
 * height, so none of them starts a reset, and the reset itself cannot start
 * another. Once Safari has settled (settleMs after the last turn) the reset
 * always runs once more, because the first one may have run while Safari was
 * still mid-turn.
 */

type Win = Window & typeof globalThis

export interface RotationOptions {
  /** Run on a desktop too. Off by default: a mouse-driven window being
   *  dragged wider would otherwise re-write the tag on every frame. */
  always?: boolean
  /** How long after a turn to look once more, for a Safari that reports the
   *  new size late. */
  settleMs?: number
}

/**
 * The tag's content for the one frame between turning and restoring: the same
 * tag with `shrink-to-fit=no` dropped if it is there, added if it is not. The
 * zoom lock (minimum-scale, maximum-scale, user-scalable) is kept, so Safari
 * recalculates the viewport without ever being unlocked, even for a frame.
 */
export function loosened(locked: string): string {
  const parts = locked.split(',').map((p) => p.trim()).filter(Boolean)
  const without = parts.filter((p) => !/^shrink-to-fit\s*=/i.test(p))
  return without.length !== parts.length ? without.join(', ') : `${locked}, shrink-to-fit=no`
}

function isTouch(win: Win): boolean {
  try {
    // 5 on an iPad (which otherwise passes for a Mac), 1+ on any phone.
    return (win.navigator?.maxTouchPoints ?? 0) > 0
  } catch {
    return false
  }
}

/**
 * Listen for turns and reset the viewport after each. Returns a function that
 * removes every listener and cancels anything pending.
 */
export function installRotationReset(win: Win = window, options: RotationOptions = {}): () => void {
  const noop = () => {}
  if (!win || !win.document) return noop
  if (!options.always && !isTouch(win)) return noop

  const doc = win.document
  const settleMs = options.settleMs ?? 350
  const frame = (fn: () => void): (() => void) => {
    if (typeof win.requestAnimationFrame === 'function') {
      const id = win.requestAnimationFrame(() => fn())
      return () => win.cancelAnimationFrame?.(id)
    }
    const id = win.setTimeout(fn, 16)
    return () => win.clearTimeout(id)
  }

  /** The layout width, which a change of zoom alone does not move. */
  const widthNow = () => {
    let w = 0
    try {
      w = doc.documentElement?.clientWidth ?? 0
    } catch {
      w = 0
    }
    if (!w) w = win.innerWidth
    return Number.isFinite(w) ? Math.round(w) : 0
  }

  let lastWidth = widthNow()
  // While a reset is in flight every event is ignored: re-writing the tag can
  // itself fire a resize, and answering that would loop.
  let busy = false
  let cancelFrame: (() => void) | null = null
  let settleTimer: ReturnType<typeof setTimeout> | null = null
  let cancelLate: (() => void) | null = null

  const scrollHome = () => {
    try {
      if ((win.scrollX || win.pageXOffset || 0) !== 0) win.scrollTo(0, win.scrollY || win.pageYOffset || 0)
    } catch {
      /* a browser without scrollTo has nothing to scroll back */
    }
  }

  const reset = () => {
    if (busy) return
    busy = true
    const meta = doc.querySelector<HTMLMetaElement>('meta[name="viewport"]')
    const locked = meta?.getAttribute('content') ?? null
    if (meta && locked) meta.setAttribute('content', loosened(locked))
    cancelFrame = frame(() => {
      cancelFrame = null
      if (meta && locked !== null) meta.setAttribute('content', locked)
      scrollHome()
      lastWidth = widthNow()
      busy = false
    })
  }

  /**
   * A turn: reset now, and reset once more when Safari has settled. The second
   * reset is unconditional: the first may have run mid-turn, a resize carrying
   * the new width may have arrived while it was busy, and a page left at the
   * old scale shows nothing a width check could catch. It is two tag writes
   * and clamps to scale 1, so running it when nothing was wrong costs nothing.
   */
  const onTurn = () => {
    // Events fired by the reset's own tag writes are not turns.
    if (busy) return
    reset()
    if (settleTimer !== null) win.clearTimeout(settleTimer)
    settleTimer = win.setTimeout(() => {
      settleTimer = null
      if (busy) {
        // Still inside a reset's frame: let it finish, then go.
        cancelLate = frame(() => {
          cancelLate = null
          reset()
        })
        return
      }
      reset()
    }, settleMs)
  }

  /** A resize: a turn only if the width changed. */
  const onResize = () => {
    if (busy) return
    const w = widthNow()
    if (w === lastWidth) return
    lastWidth = w
    onTurn()
  }

  const vv = win.visualViewport ?? null
  const orientation = (win.screen as Screen | undefined)?.orientation ?? null
  win.addEventListener('orientationchange', onTurn)
  win.addEventListener('resize', onResize)
  vv?.addEventListener?.('resize', onResize)
  orientation?.addEventListener?.('change', onTurn)

  return () => {
    win.removeEventListener('orientationchange', onTurn)
    win.removeEventListener('resize', onResize)
    vv?.removeEventListener?.('resize', onResize)
    orientation?.removeEventListener?.('change', onTurn)
    cancelFrame?.()
    cancelLate?.()
    if (settleTimer !== null) win.clearTimeout(settleTimer)
    busy = false
  }
}
