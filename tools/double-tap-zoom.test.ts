// @vitest-environment happy-dom
/// <reference lib="dom" />
/**
 * iPad, 7 Dec (Brien): "When I take a photo, after it takes the photo the
 * screen seems to zoom in and my product becomes zoomed in."
 *
 * Both iPad cameras sit inside a box that scrolls (Studio's form panel,
 * the Bulk add sheet), and touch-action is only worked out up to the nearest
 * scrolling box, so html's `manipulation` did not reach the camera buttons:
 * Camera then Take tapped quickly, or Take twice, was a double tap and Safari
 * zoomed the page in. These tests run the real touch-action rules of
 * src/index.css through the same check the UI audit uses
 * (tools/double-tap-zoom.mjs).
 */
import { afterEach, describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { doubleTapZoomable } from './double-tap-zoom.mjs'

const css = readFileSync(join(process.cwd(), 'src/index.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')

/** Every top-level rule of index.css that sets touch-action, as written. */
function touchRules(): string[] {
  const out: string[] = []
  for (const m of css.matchAll(/(?<=^|[;}])\s*([^{}@;]+)\{([^{}]*)\}/g)) {
    if (/touch-action\s*:/.test(m[2]!)) out.push(`${m[1]!.trim()} {${m[2]}}`)
  }
  return out
}

function page(rules: string[]) {
  const style = document.createElement('style')
  style.textContent = rules.join('\n')
  document.head.appendChild(style)
  // The iPad camera's shape: buttons and the preview inside a scrolling panel
  // (Studio's .listing-form-panel, the Bulk add sheet), and one control outside.
  document.body.innerHTML = `
    <header><button>Back</button></header>
    <div class="panel" style="overflow-y: auto">
      <div class="studio-photo-square"><video></video></div>
      <div><button>Camera</button><button>Take</button></div>
    </div>`
  ;(window as unknown as { __doubleTapCheckAll: boolean }).__doubleTapCheckAll = true
}

afterEach(() => {
  document.head.innerHTML = ''
  document.body.innerHTML = ''
})

describe('double-tap zoom on the iPad cameras', () => {
  it('html alone leaves the controls inside a scrolling box zoomable (the bug)', () => {
    page(['html { touch-action: manipulation; }'])
    const hit = doubleTapZoomable(20)
    expect(hit).toContain('Take')
    expect(hit).toContain('Camera')
    expect(hit).not.toContain('Back')
  })

  it('the touch-action rules in index.css stop double-tap zoom everywhere, scrolling boxes included', () => {
    const rules = touchRules()
    expect(rules.some((r) => r.startsWith('html'))).toBe(true)
    page(rules)
    expect(doubleTapZoomable(20)).toEqual([])
  })

  it('a scrolling box declared in index.css cannot bring it back', () => {
    page(touchRules())
    // The real Studio iPad panel rule, which makes the camera's box scroll.
    expect(css).toMatch(/\.listing-form-panel \{[^}]*overflow-y: auto/)
    const panel = document.querySelector<HTMLElement>('.panel')!
    panel.style.overflowY = 'scroll'
    expect(doubleTapZoomable(20)).toEqual([])
  })
})
