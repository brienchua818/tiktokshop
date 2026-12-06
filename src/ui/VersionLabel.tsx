import { BUILD, compactVersionLabel, versionLabel, type BuildInfo } from '../lib/version'

/**
 * The build this screen is running, on every screen, without scrolling.
 *
 * Brien, 6 Dec: so that a photo of any phone or iPad, or a refresh, shows
 * which build it is (src/lib/version.ts has why). Rendered once, beside the
 * app rather than inside it (main.tsx), so it is there on the sign-in screen,
 * the loading screen and a screen that failed to draw as well.
 *
 * Where it sits, and why there:
 *
 *   - Pinned to the top, over the header's bottom border, at the right — a
 *     small tab straddling the line. The header's own controls are centred in
 *     its 44 px strip and end 6 px above the line, and the page's content
 *     starts 8 px below it, so the tab sits in space nothing else draws in.
 *     Nothing in the header moves or shrinks for it: Classic's layout is
 *     exactly as it was, and nothing new wraps at 320 px.
 *   - 56 px in from the right edge, clear of the listing's refresh button
 *     (44 px, the last thing in the strip), in the same place on every screen.
 *   - Over the header (z 30, the header is 20) and under every sheet and
 *     its scrim (40 and up). With a sheet open the label is where the header
 *     is: dimmed behind the scrim, readable in a photo, and never drawn over
 *     the sheet's own controls — on a short screen a sheet's top edge reaches
 *     this strip, and a label over its Close button would be a fault, not a
 *     feature. It takes no taps (`pointer-events: none`): a tap there lands
 *     on whatever is beneath, as if it were not drawn.
 *   - The compact form ("6 Dec 14:05") under 400 px wide, the full form with
 *     the commit from 400 px up — the same breakpoint the live pill uses.
 */
export default function VersionLabel({ build = BUILD }: { build?: BuildInfo }) {
  const full = versionLabel(build)
  return (
    <div className="fixed top-0 inset-x-0 z-30 pointer-events-none">
      <div className="relative max-w-5xl mx-auto h-11">
        <span
          data-testid="app-version"
          aria-label={`Version ${full}`}
          className="absolute right-14 top-10 h-3 px-1.5 inline-flex items-center rounded-full bg-surface border border-line text-[10px] leading-none text-faint tabular-nums whitespace-nowrap select-none"
        >
          <span className="min-[400px]:hidden">{compactVersionLabel(build)}</span>
          <span className="hidden min-[400px]:inline">{full}</span>
        </span>
      </div>
    </div>
  )
}
