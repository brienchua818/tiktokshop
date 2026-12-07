/**
 * Which controls on the page a double tap would zoom (iPad, 7 Dec: "after it
 * takes the photo the screen seems to zoom in").
 *
 * The browser decides a tap's touch behaviour from the tapped element up to
 * the nearest box that scrolls, that box included, and nothing above it
 * (Pointer Events, "determining supported touch behavior"; WebKit's
 * Style::Adjuster computeUsedTouchAction resets to `auto` at every
 * user-scrollable box). Double-tap zoom is allowed only when every
 * touch-action on that path is `auto`. So `touch-action: manipulation` on
 * html alone stops it outside scrolling boxes and nowhere inside them.
 *
 * Self-contained (no imports, no closures) so the UI audit can hand it to
 * page.evaluate as it is, and the unit test can run it in happy-dom.
 * Returns up to `limit` labels of visible buttons a double tap would zoom.
 */
export function doubleTapZoomable(limit = 8) {
  const scrolls = (v) => v === 'auto' || v === 'scroll'
  const zoomable = (el) => {
    for (let node = el; node && node.nodeType === 1; node = node.parentElement) {
      const s = getComputedStyle(node)
      const action = (s.touchAction || 'auto').trim()
      if (action !== 'auto') return false
      // The nearest scrolling box is the last one that counts.
      if (scrolls(s.overflowX) || scrolls(s.overflowY)) return true
    }
    return true
  }
  const out = []
  for (const b of document.querySelectorAll('button, [role="button"], video, img')) {
    if (out.length >= limit) break
    const r = b.getBoundingClientRect()
    // happy-dom lays nothing out: no size there means "check it anyway".
    const laidOut = r.width > 0 || r.height > 0
    if (!laidOut && typeof window !== 'undefined' && !window.__doubleTapCheckAll) continue
    if (!zoomable(b)) continue
    const label = (b.getAttribute('aria-label') || b.textContent || b.getAttribute('alt') || b.tagName).trim().slice(0, 40)
    out.push(label || b.tagName)
  }
  return out
}
