import { useEffect, useRef, useSyncExternalStore, type Ref } from 'react'
import { BUILD, compactVersionLabel, versionLabel, type BuildInfo } from '../lib/version'

/**
 * The build this screen is running, on every screen, without scrolling.
 *
 * Brien, 6 Dec: so that a photo of any phone or iPad, or a refresh, shows
 * which build it is (src/lib/version.ts has why).
 *
 * Two placements, one label on screen at a time:
 *
 *   - `header`: inside the app's sticky header (App.tsx), so it is wherever
 *     the header is. Installed to the home screen, the body is padded by the
 *     notch and status bar (index.css), so the header starts 20-59 px down
 *     (and is pushed in from the sides on an iPad turned sideways); a label
 *     pinned to the viewport instead drifted into the header's middle row
 *     and over the "More" tab on iPads, and into the status bar on iPhones.
 *     Being part of the header, it cannot drift from it.
 *   - `screen` (main.tsx): for screens with no header (sign-in, loading, a
 *     shell that failed to draw), and for the moment the header is off
 *     screen: a sheet opened on a page scrolled down locks the body's
 *     scroll (useDismiss), and the sticky header then scrolls away with the
 *     body. Fixed to the top, offset by the same safe-area insets the body
 *     uses. It hides while a header label is on screen, so there is never a
 *     second one.
 *
 * Where it sits: a small tab straddling the header's bottom line at the
 * right, 56 px in from the edge (clear of the refresh button, the last thing
 * in the strip). The header's controls are centred in its 44 px strip and
 * their visible chips end 6 px above the line; the page's content starts
 * 8 px below it. Nothing in the header moves or shrinks for it, so Classic's
 * layout is exactly as it was and nothing new wraps at 320 px. It takes no
 * taps (`pointer-events: none`). Sheets and their scrims (z 40 and up) are
 * drawn over it, as over the header: with a sheet open it is dimmed behind
 * the scrim, still readable in a photo, and never over a sheet's controls.
 *
 * The compact form ("6 Dec 14:05") under 400 px wide, the full form with the
 * commit from 400 px up, the same breakpoint the live pill uses.
 */

/** Header labels mounted, and how many of them are on screen right now. */
let headerLabels = 0
let headerOnScreen = 0
const listeners = new Set<() => void>()
const subscribe = (fn: () => void) => {
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}
const changed = () => listeners.forEach((fn) => fn())

function Tab({ build, tabRef }: { build: BuildInfo; tabRef?: Ref<HTMLSpanElement> }) {
  const full = versionLabel(build)
  return (
    <div className="relative max-w-5xl mx-auto h-11">
      <span
        ref={tabRef}
        data-testid="app-version"
        aria-label={`Version ${full}`}
        className="absolute right-14 top-10 h-3 px-1.5 inline-flex items-center rounded-full bg-surface border border-line text-[10px] leading-none text-faint tabular-nums whitespace-nowrap select-none"
      >
        <span className="min-[400px]:hidden">{compactVersionLabel(build)}</span>
        <span className="hidden min-[400px]:inline">{full}</span>
      </span>
    </div>
  )
}

export default function VersionLabel({
  build = BUILD,
  placement = 'screen',
}: {
  build?: BuildInfo
  placement?: 'header' | 'screen'
}) {
  const inHeader = placement === 'header'
  const ref = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    if (!inHeader) return
    // On screen until the browser says otherwise; a browser that cannot say
    // keeps it so, as before this check existed.
    let seen = true
    headerLabels++
    headerOnScreen++
    changed()
    const set = (now: boolean) => {
      if (now === seen) return
      seen = now
      headerOnScreen += now ? 1 : -1
      changed()
    }
    const node = ref.current
    const io =
      node && typeof IntersectionObserver === 'function'
        ? new IntersectionObserver((entries) => {
            const e = entries[entries.length - 1]
            if (e) set(e.isIntersecting && e.intersectionRatio > 0.9)
          }, { threshold: [0, 0.9, 1] })
        : null
    if (node) io?.observe(node)
    return () => {
      io?.disconnect()
      headerLabels--
      if (seen) headerOnScreen--
      changed()
    }
  }, [inHeader])
  const headerShown = useSyncExternalStore(subscribe, () => headerLabels > 0 && headerOnScreen > 0, () => false)

  if (inHeader) {
    return (
      <div data-version-layer="header" className="absolute top-0 inset-x-0 z-10 pointer-events-none">
        <Tab build={build} tabRef={ref} />
      </div>
    )
  }
  if (headerShown) return null
  return (
    <div
      data-version-layer="screen"
      className="fixed top-0 inset-x-0 z-30 pointer-events-none"
      style={{ paddingTop: 'calc(var(--sa-top) + var(--moved-h, 0px))', paddingLeft: 'var(--sa-left)', paddingRight: 'var(--sa-right)' }}
    >
      <Tab build={build} />
    </div>
  )
}
