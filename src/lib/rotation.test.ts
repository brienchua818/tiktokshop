// @vitest-environment happy-dom
/**
 * Turning the iPad snaps the page back to its width (Brien, 4 Dec).
 *
 * Safari itself is not available here, so this holds the module to what it
 * promises: a turn re-writes the viewport tag for one frame and puts back
 * exactly what the page shipped with (the pinch lock is never lifted, not even
 * for that frame), the reset always runs once more after Safari settles (so a
 * page left at the landscape scale is caught), a sideways
 * scroll is returned to the left edge, a height-only resize (URL bar, keyboard,
 * scrolling) does nothing, and the reset never feeds itself.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { installRotationReset, loosened } from './rotation'

const LOCKED =
  'width=device-width, initial-scale=1.0, minimum-scale=1.0, maximum-scale=1.0, user-scalable=no, viewport-fit=cover, shrink-to-fit=no'
const LOCK = /minimum-scale=1\.0, maximum-scale=1\.0, user-scalable=no/

let meta: HTMLMetaElement
let frames: FrameRequestCallback[]
let writes: string[]
let uninstall: () => void
/** Called after every write to the tag; a test can make it fire events. */
let afterWrite: () => void

function setWidth(width: number, height = 834) {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: width })
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: height })
}

/** Run every queued animation frame, as the browser would on its next paint. */
function flushFrames() {
  const run = frames
  frames = []
  run.forEach((f) => f(0))
}

beforeEach(() => {
  // Timers only: animation frames are queued by hand below.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  document.head.innerHTML = ''
  meta = document.createElement('meta')
  meta.setAttribute('name', 'viewport')
  meta.setAttribute('content', LOCKED)
  document.head.appendChild(meta)

  writes = []
  afterWrite = () => {}
  const set = meta.setAttribute.bind(meta)
  meta.setAttribute = (name: string, value: string) => {
    set(name, value)
    if (name === 'content') {
      writes.push(value)
      afterWrite()
    }
  }

  frames = []
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
    frames.push(cb)
    return frames.length
  })
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {})
  Object.defineProperty(window, 'visualViewport', { configurable: true, value: undefined })
  Object.defineProperty(window, 'scrollX', { configurable: true, writable: true, value: 0 })
  Object.defineProperty(window, 'scrollY', { configurable: true, writable: true, value: 0 })
  setWidth(1194)
  uninstall = () => {}
})

afterEach(() => {
  uninstall()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('loosened', () => {
  it('drops shrink-to-fit=no and keeps the zoom lock', () => {
    expect(loosened(LOCKED)).toBe(
      'width=device-width, initial-scale=1.0, minimum-scale=1.0, maximum-scale=1.0, user-scalable=no, viewport-fit=cover',
    )
    expect(loosened(LOCKED)).toMatch(LOCK)
  })
  it('adds shrink-to-fit=no when it is not there, so the content still differs', () => {
    expect(loosened('width=device-width')).toBe('width=device-width, shrink-to-fit=no')
  })
})

describe('installRotationReset', () => {
  it('does nothing on a desktop without touch unless asked', () => {
    Object.defineProperty(navigator, 'maxTouchPoints', { configurable: true, value: 0 })
    uninstall = installRotationReset(window)
    setWidth(834, 1194)
    window.dispatchEvent(new Event('orientationchange'))
    window.dispatchEvent(new Event('resize'))
    expect(frames).toHaveLength(0)
    expect(writes).toEqual([])
  })

  it('runs on a touch screen such as an iPad without being asked', () => {
    Object.defineProperty(navigator, 'maxTouchPoints', { configurable: true, value: 5 })
    uninstall = installRotationReset(window)
    setWidth(834, 1194)
    window.dispatchEvent(new Event('orientationchange'))
    flushFrames()
    expect(writes).toEqual([loosened(LOCKED), LOCKED])
  })

  it('on a turn, re-writes the viewport tag for one frame and restores it exactly', () => {
    const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
    uninstall = installRotationReset(window, { always: true })

    setWidth(834, 1194)
    window.dispatchEvent(new Event('orientationchange'))
    expect(meta.getAttribute('content')).toBe(loosened(LOCKED))
    // The lock holds even in the in-between frame.
    expect(meta.getAttribute('content')).toMatch(LOCK)

    flushFrames()
    expect(meta.getAttribute('content')).toBe(LOCKED)
    // Nothing was scrolled sideways, so nothing to scroll back.
    expect(scrollTo).not.toHaveBeenCalled()
  })

  it('scrolls a sideways offset back to the left edge, keeping the vertical position', () => {
    const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
    uninstall = installRotationReset(window, { always: true })
    ;(window as unknown as { scrollX: number }).scrollX = 360
    ;(window as unknown as { scrollY: number }).scrollY = 900

    setWidth(834, 1194)
    window.dispatchEvent(new Event('resize'))
    flushFrames()
    expect(scrollTo).toHaveBeenCalledWith(0, 900)
    expect(meta.getAttribute('content')).toBe(LOCKED)
  })

  it('answers screen.orientation and visualViewport too', () => {
    const orientation = new EventTarget()
    const vv = Object.assign(new EventTarget(), { width: 1194, height: 834, scale: 1 })
    Object.defineProperty(window.screen, 'orientation', { configurable: true, value: orientation })
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: vv })
    uninstall = installRotationReset(window, { always: true })

    orientation.dispatchEvent(new Event('change'))
    flushFrames()
    expect(writes).toEqual([loosened(LOCKED), LOCKED])

    // A visualViewport resize that carries a new layout width is a turn.
    setWidth(834, 1194)
    vv.dispatchEvent(new Event('resize'))
    flushFrames()
    expect(writes).toEqual([loosened(LOCKED), LOCKED, loosened(LOCKED), LOCKED])
  })

  it('a change of zoom alone (focus zoom) is not a turn', () => {
    const vv = Object.assign(new EventTarget(), { width: 1194, height: 834, scale: 1 })
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: vv })
    uninstall = installRotationReset(window, { always: true })
    vv.scale = 1.4
    vv.width = 853
    vv.dispatchEvent(new Event('resize'))
    flushFrames()
    vi.runAllTimers()
    expect(writes).toEqual([])
  })

  it('resets again after settling when Safari keeps the landscape scale (vv.width unchanged)', () => {
    // Turned to portrait, but Safari kept scale 0.7: the visual viewport still
    // reads 1194 px, so nothing width-based would notice. The settle pass must
    // run the reset anyway, after Safari has finished turning.
    const vv = Object.assign(new EventTarget(), { width: 1194, height: 834, scale: 1 })
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: vv })
    uninstall = installRotationReset(window, { always: true, settleMs: 350 })
    window.dispatchEvent(new Event('orientationchange'))
    vv.scale = 0.7
    vv.dispatchEvent(new Event('resize'))
    flushFrames()
    expect(writes).toEqual([loosened(LOCKED), LOCKED])
    vi.advanceTimersByTime(350)
    flushFrames()
    expect(writes).toEqual([loosened(LOCKED), LOCKED, loosened(LOCKED), LOCKED])
    expect(meta.getAttribute('content')).toBe(LOCKED)
  })

  it('a resize carrying the new width while a reset is busy is still answered after settling', () => {
    uninstall = installRotationReset(window, { always: true, settleMs: 350 })
    window.dispatchEvent(new Event('orientationchange'))
    // Mid-frame, Safari reports portrait; the busy reset ignores it.
    setWidth(834, 1194)
    window.dispatchEvent(new Event('resize'))
    flushFrames()
    expect(writes).toHaveLength(2)
    vi.advanceTimersByTime(350)
    flushFrames()
    expect(writes).toHaveLength(4)
    expect(meta.getAttribute('content')).toBe(LOCKED)
  })

  it('a settle that lands inside a busy frame waits for it, then resets', () => {
    uninstall = installRotationReset(window, { always: true, settleMs: 350 })
    window.dispatchEvent(new Event('orientationchange'))
    // Do not flush: the first reset is still busy when the settle timer fires.
    vi.advanceTimersByTime(350)
    flushFrames()
    flushFrames()
    expect(writes).toEqual([loosened(LOCKED), LOCKED, loosened(LOCKED), LOCKED])
    expect(frames).toHaveLength(0)
  })

  it('ignores a height-only resize: URL bar, keyboard, scrolling', () => {
    uninstall = installRotationReset(window, { always: true })
    setWidth(1194, 700)
    window.dispatchEvent(new Event('resize'))
    window.dispatchEvent(new Event('scroll'))
    setWidth(1194, 500)
    window.dispatchEvent(new Event('resize'))
    flushFrames()
    vi.runAllTimers()
    expect(writes).toEqual([])
  })

  it('never feeds itself: resizes fired by its own re-write do not start another', () => {
    uninstall = installRotationReset(window, { always: true })
    // Re-writing the tag makes the browser fire resize, sometimes with the
    // width still moving. A loop would show as ever more writes.
    let w = 834
    afterWrite = () => {
      w = w === 834 ? 835 : 834
      setWidth(w, 1194)
      window.dispatchEvent(new Event('resize'))
      window.dispatchEvent(new Event('orientationchange'))
    }

    setWidth(834, 1194)
    window.dispatchEvent(new Event('orientationchange'))
    for (let i = 0; i < 50; i++) {
      flushFrames()
      vi.advanceTimersByTime(400)
    }
    afterWrite = () => {}
    flushFrames()
    vi.runAllTimers()
    flushFrames()
    // One turn writes twice (loosen, restore), and the settle pass may do
    // that once more. Fifty frames of events provoked by its own writes must
    // not add to it.
    expect(meta.getAttribute('content')).toBe(LOCKED)
    expect(frames).toHaveLength(0)
    expect(writes.length).toBeLessThanOrEqual(4)
  })

  it('looks once more after settling, for a Safari that reports the new width late', () => {
    uninstall = installRotationReset(window, { always: true, settleMs: 300 })
    // orientationchange arrives while innerWidth still reads landscape.
    window.dispatchEvent(new Event('orientationchange'))
    flushFrames()
    expect(writes).toEqual([loosened(LOCKED), LOCKED])
    setWidth(834, 1194)
    vi.advanceTimersByTime(300)
    flushFrames()
    expect(writes).toEqual([loosened(LOCKED), LOCKED, loosened(LOCKED), LOCKED])
    expect(meta.getAttribute('content')).toBe(LOCKED)
  })

  it('is safe with no viewport tag, no requestAnimationFrame and no scrollTo', () => {
    meta.remove()
    vi.restoreAllMocks()
    const raf = window.requestAnimationFrame
    const scrollTo = window.scrollTo
    Object.defineProperty(window, 'requestAnimationFrame', { configurable: true, writable: true, value: undefined })
    Object.defineProperty(window, 'scrollTo', { configurable: true, writable: true, value: undefined })
    try {
      uninstall = installRotationReset(window, { always: true })
      setWidth(834, 1194)
      expect(() => window.dispatchEvent(new Event('orientationchange'))).not.toThrow()
      expect(() => vi.runAllTimers()).not.toThrow()
    } finally {
      Object.defineProperty(window, 'requestAnimationFrame', { configurable: true, writable: true, value: raf })
      Object.defineProperty(window, 'scrollTo', { configurable: true, writable: true, value: scrollTo })
    }
  })

  it('stops listening once removed', () => {
    uninstall = installRotationReset(window, { always: true })
    uninstall()
    setWidth(834, 1194)
    window.dispatchEvent(new Event('orientationchange'))
    window.dispatchEvent(new Event('resize'))
    expect(frames).toHaveLength(0)
    expect(writes).toEqual([])
  })
})
