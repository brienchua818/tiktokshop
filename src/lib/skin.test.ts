// @vitest-environment happy-dom
/** The display style: Classic unless chosen, remembered per device (29 Nov). */
import { describe, it, expect, beforeEach } from 'vitest'
import { applySkin, readSkin, setSkin } from './skin'

describe('display style', () => {
  beforeEach(() => {
    localStorage.clear()
    document.documentElement.removeAttribute('data-skin')
    document.getElementById('tikshop-studio-font')?.remove()
  })

  it('is Classic on a device that never chose, with no attribute on the page', () => {
    expect(readSkin()).toBe('classic')
    applySkin(readSkin())
    expect(document.documentElement.hasAttribute('data-skin')).toBe(false)
    expect(document.getElementById('tikshop-studio-font')).toBeNull()
  })

  it('Studio is remembered, marks the page and loads its font once', () => {
    setSkin('studio')
    expect(readSkin()).toBe('studio')
    expect(document.documentElement.getAttribute('data-skin')).toBe('studio')
    setSkin('studio')
    expect(document.querySelectorAll('#tikshop-studio-font')).toHaveLength(1)
  })

  it('switching back to Classic takes the page back to exactly the old look', () => {
    setSkin('studio')
    setSkin('classic')
    expect(readSkin()).toBe('classic')
    expect(document.documentElement.hasAttribute('data-skin')).toBe(false)
  })

  it('an unknown stored value is Classic', () => {
    localStorage.setItem('tikshop.skin', 'neon')
    expect(readSkin()).toBe('classic')
  })
})
