// @vitest-environment happy-dom
/**
 * The word pad is Studio's alone (Brien approved, 5 Dec). Classic — the
 * default, and what Sheerah uses — must look and behave exactly as before:
 * the same single input, no suggestion row, no switch, no pad, and not even
 * a request for the shared words.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { setSkin } from '../lib/skin'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const wordPad = vi.fn(async () => {
  throw new Error('offline')
})
// The word pad is switched off in the app for now (wordpad/flag.ts); these
// tests are about the pad itself, so they run with it on.
vi.mock('../wordpad/flag', () => ({ WORDPAD_ON: true }))
vi.mock('../lib/api', async (orig) => {
  const real = await orig<typeof import('../lib/api')>()
  return {
    ...real,
    api: {
      ...real.api,
      reserveIdentifier: vi.fn(async () => {
        throw new Error('offline')
      }),
      listedSkus: vi.fn(async () => []),
      listingAllowance: vi.fn(async () => {
        throw new Error('offline')
      }),
      wordPad: () => wordPad(),
    },
  }
})
vi.mock('../offline/queue', async (orig) => ({
  ...(await orig<typeof import('../offline/queue')>()),
  enqueue: vi.fn(async () => {}),
  allDrafts: vi.fn(async () => []),
  removeDraft: vi.fn(async () => {}),
}))
vi.mock('../offline/runner', () => ({ onQueueChange: () => () => {} }))
vi.mock('./DraftQueue', () => ({ default: () => null }))

import ListingDetail from './ListingDetail'
import { resetWordPadStore } from '../wordpad/store'

const flush = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 0))
  })
const shop = { shop_id: 'HZ', brand: 'HOUZE' } as never
const listing = {
  listing_id: 'L1',
  shop_id: 'HZ',
  product_name: 'Trays',
  supplier: null,
  default_weight_kg: null,
  created_at: '',
} as never

let root: Root | null = null
let el: HTMLElement
async function render() {
  el = document.createElement('div')
  document.body.appendChild(el)
  root = createRoot(el)
  await act(async () => {
    root!.render(<ListingDetail shop={shop} listing={listing} onBack={() => {}} onQueueChange={() => {}} />)
  })
  await flush()
}
const variantInputs = () =>
  [...document.querySelectorAll('input')].filter((i) => /variant name/i.test(i.getAttribute('aria-label') ?? ''))

beforeEach(() => {
  document.body.innerHTML = ''
  localStorage.clear()
  wordPad.mockClear()
  resetWordPadStore()
})
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  setSkin('classic')
})

describe('Classic is untouched by the word pad', () => {
  it('renders the one variant input exactly as before, with no switch, chips or pad, and asks for nothing', async () => {
    setSkin('classic')
    // Even a device that chose the pad in Studio opens Classic on the plain input.
    localStorage.setItem('tikshop.wordpad.open', '"pad"')
    await render()
    const inputs = variantInputs()
    expect(inputs).toHaveLength(1)
    const i = inputs[0]!
    expect(i.hidden).toBe(false)
    expect(i.getAttribute('placeholder')).toBe('Variant name — say it, or type it')
    expect(i.className).toBe(
      'w-full bg-sunken border border-line rounded-lg px-3 h-11 text-sm text-fg outline-none focus:border-accent',
    )
    expect(i.getAttribute('inputmode')).toBeNull()
    expect(document.querySelector('[aria-label="Switch to word pad"], [aria-label="Switch to keyboard"]')).toBeNull()
    expect(document.querySelector('[aria-label="Word pad"]')).toBeNull()
    expect(document.body.textContent).not.toMatch(/Word pad|Same as/)
    expect(document.documentElement.classList.contains('wp-open')).toBe(false)
    expect(wordPad).not.toHaveBeenCalled()
  })

  it("Classic does not even load the word pad's code", async () => {
    setSkin('classic')
    const src = (await import('./ListingDetail.tsx?raw')).default as string
    // Only a type and the identifier helper are imported statically; the pad
    // itself is a dynamic import, reached only in the Studio branch.
    expect(src).not.toMatch(/^import (?!type)[^\n]*'\.\.\/wordpad\/(WordPad|logic|store|Customise)'/m)
    expect(src).toMatch(/import\('\.\.\/wordpad\/WordPad'\)/)
  })

  it('Studio has the switch under the same labelled field', async () => {
    setSkin('studio')
    await render()
    // Until the pad's code arrives (it is loaded on demand), the same field
    // is the plain input; then the switch appears under it.
    expect(variantInputs()).toHaveLength(1)
    for (let n = 0; n < 50 && !document.querySelector('[aria-label="Switch to word pad"]'); n++) await flush()
    expect(variantInputs()).toHaveLength(1)
    expect(document.querySelector('[aria-label="Switch to word pad"]')).not.toBeNull()
    expect(wordPad).toHaveBeenCalledTimes(1)
  })
})
