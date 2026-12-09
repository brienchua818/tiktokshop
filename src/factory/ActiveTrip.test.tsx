// @vitest-environment happy-dom
/**
 * The trip in force, shown where a listing gets its letter (docs/factory-
 * trips.md 7.2), and the factory chip's words: a long name wraps, the state
 * words never break and are never cut.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act } from 'react'
import { createRoot } from 'react-dom/client'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const h = vi.hoisted(() => ({
  answer: { source: 'truth', active_trip: 'China Dec 2026', listings: [] } as Record<string, unknown>,
  api: { listingFactories: vi.fn() },
}))
vi.mock('../lib/api', async (orig) => {
  const real = await orig<typeof import('../lib/api')>()
  return { ...real, api: { ...real.api, ...h.api } }
})

import { TripPill, resetActiveTrip } from './ActiveTrip'
import FactoryChip from './FactoryChip'

const flush = () => act(async () => { for (let i = 0; i < 4; i++) await new Promise((r) => setTimeout(r, 0)) })
async function render(node: React.ReactNode) {
  const el = document.createElement('div')
  document.body.appendChild(el)
  await act(async () => { createRoot(el).render(node) })
  await flush()
  return el
}

beforeEach(() => {
  document.body.innerHTML = ''
  resetActiveTrip()
  h.api.listingFactories.mockReset()
  h.api.listingFactories.mockImplementation(async () => h.answer)
})

describe('the active trip pill', () => {
  it('names the trip a new letter is read through', async () => {
    const el = await render(<TripPill />)
    expect(el.querySelector('[data-trip-pill="active"]')!.textContent).toBe('Trip: China Dec 2026')
    expect(h.api.listingFactories).toHaveBeenCalledWith({ listing_ids: [] })
  })
  it('is amber when trips exist but none is active', async () => {
    h.api.listingFactories.mockImplementation(async () => ({ source: 'truth', active_trip: '', listings: [] }))
    const el = await render(<TripPill />)
    expect(el.querySelector('[data-trip-pill="none"]')!.textContent).toBe('No active trip')
  })
  it('says nothing before trips are set up, or when the read fails', async () => {
    h.api.listingFactories.mockImplementation(async () => ({ source: 'legacy', listings: [] }))
    expect((await render(<TripPill />)).querySelector('[data-trip-pill]')).toBeNull()
    resetActiveTrip()
    h.api.listingFactories.mockImplementation(async () => { throw new Error('offline') })
    expect((await render(<TripPill />)).querySelector('[data-trip-pill]')).toBeNull()
  })
})

describe('the factory chip words', () => {
  it('a provisional chip keeps "· not locked yet" whole, and nothing is truncated', async () => {
    const el = await render(
      <FactoryChip listingId="" info={{ factory: 'Jodhpur Furniture Supplier', factory_id: 'F007', lock: 'unlocked', factory_via: 'provisional' }} />,
    )
    const state = el.querySelector('[data-chip-state]')!
    expect(state.textContent).toBe('· not locked yet')
    expect(state.className).toContain('whitespace-nowrap')
    expect(el.querySelector('.truncate')).toBeNull()
    expect(el.textContent).toContain('Jodhpur Furniture Supplier')
  })
})
