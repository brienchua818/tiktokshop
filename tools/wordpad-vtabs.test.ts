// @vitest-environment node
/**
 * The word pad's side tabs on a wide iPad (5 Dec, verified): on an iPad on
 * its side the five suggested tabs do not all fit beside the words, and the
 * last one (Offer) sat below the list with no cue. The list fades at its
 * foot, as the bottom tab row fades at its right edge, with room to scroll
 * the last tab clear of the fade. CSS no rendering test can see, so the
 * rules are asserted here.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'

const css = readFileSync(new URL('../src/index.css', import.meta.url), 'utf8')
const rule = (sel: string) => {
  const m = new RegExp(`(?:^|\\n)${sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\{([^}]*)\\}`).exec(css)
  return (m?.[1] ?? '').replace(/\/\*[\s\S]*?\*\//g, '')
}

describe('the side tab list', () => {
  it('scrolls, and fades at its foot so a tab below is plainly there', () => {
    const r = rule('.wp-vtabs')
    expect(r).toMatch(/overflow-y:\s*auto/)
    expect(r).toMatch(/(^|\s)mask:\s*linear-gradient\(180deg, #000 calc\(100% - 24px\), transparent\)/)
    expect(r).toMatch(/-webkit-mask:\s*linear-gradient\(180deg/)
  })
  it('leaves room for the last tab to scroll clear of the fade', () => {
    expect(rule('.wp-vtabs')).toMatch(/padding-bottom:\s*24px/)
  })
  it('keeps the bottom tab row fading at its right edge, as before', () => {
    expect(rule('.wp-cats')).toMatch(/mask:\s*linear-gradient\(90deg/)
  })
})
