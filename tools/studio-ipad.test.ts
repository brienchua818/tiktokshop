// @vitest-environment node
/**
 * Guards the "Studio iPad" section at the end of src/index.css (iPad design,
 * 30 Nov): the Listing screen on a landscape iPad fits the viewport, each
 * column scrolling inside itself, with the square photo capped by the height.
 *
 * CSS no rendering test can see, so this asserts the rules instead: Studio
 * only, landscape only, inside the listing screen only — so Classic, phones
 * and a portrait iPad cannot be touched by it — and a photo never so small
 * that its four buttons stop reading. The hooks it needs are checked in
 * src/live-listing/ListingDetail.ipad.test.tsx.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'

const css = readFileSync(new URL('../src/index.css', import.meta.url), 'utf8')
const start = css.indexOf('Studio iPad: the Listing screen')
const section = css.slice(css.lastIndexOf('/*', start))
const media = section.match(/@media([^{]*)\{/)?.[1] ?? ''
const rules = section.replace(/\/\*[\s\S]*?\*\//g, '')
const selectors = [...rules.matchAll(/^\s*([^@/{}\n][^{}]*)\{/gm)]
  .flatMap((m) => m[1]!.split(','))
  .map((s) => s.trim())
  .filter(Boolean)

describe('the Studio iPad CSS', () => {
  it('is the last section of index.css', () => {
    expect(start).toBeGreaterThan(0)
    expect(section.match(/@media/g)).toHaveLength(1)
  })

  it('only applies to a landscape screen at least 1024 px wide', () => {
    expect(media).toContain('orientation: landscape')
    expect(media).toContain('min-width: 1024px')
    expect(media).toContain('min-height: 600px')
  })

  it('only matches in Studio, inside the listing screen', () => {
    expect(selectors.length).toBeGreaterThan(5)
    for (const s of selectors) expect(s).toMatch(/^:root\[data-skin='studio'\] \.listing-detail\b/)
  })

  it('makes the page fit the viewport and each column scroll inside itself', () => {
    expect(section).toMatch(/\.listing-detail \{[^}]*height: calc\(\s*100dvh/)
    expect(section).toMatch(/\.listing-form-panel \{[^}]*overflow-y: auto/)
    expect(section).toMatch(/div:has\(> ul\) \{[^}]*overflow-y: auto/)
    // The queue is no longer sticky: the page under it does not scroll.
    expect(section).toMatch(/\.listing-queue \{[^}]*position: static/)
  })

  it('caps the square by the height, never below where its four buttons read', () => {
    const rule = section.match(/\.studio-photo-square \{[^}]*width: min\(100%, max\(([\d.]+)rem, 100dvh - ([\d.]+)rem\)\)/)
    expect(rule).not.toBeNull()
    expect(Number(rule![1])).toBeGreaterThanOrEqual(18.5)
    // On the 834 px design screen the square is about 337 px: the form fits.
    expect(834 - Number(rule![2]) * 16).toBeGreaterThan(300)
  })
})
