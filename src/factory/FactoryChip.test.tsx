// @vitest-environment happy-dom
/**
 * A listing's factory chip (docs/factory-trips.md 7.2 items 4 and 5): the four
 * states and the conflict badge on the Orders screen, the listing's factory
 * sheet with its history, and Change factory (admins only) sending what the
 * phone showed so a change made meanwhile is refused, not overwritten.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { AdminContext } from '../lib/admin'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const h = vi.hoisted(() => {
  const L = (id: string, name: string, over: Record<string, unknown>) => ({
    listing_id: id, product_name: name, units: 2, order_count: 1, unsold_units: 0, revenue: 20, latest_order_sgt: '', ...over,
  })
  return {
    api: {
      orderSummary: vi.fn(async () => ({
        from: '', to: '', total_orders: 5, total_units: 10, total_revenue: 100,
        factories: { names: ['Malani', 'Arawali'], source: 'truth', active_trip: 'India Dec 2026', active_trip_id: 'T001' },
        listings: [
          L('7000000000000000001', '(A) INDIA locked', { factory: 'Malani', factory_id: 'F001', lock: 'locked', factory_via: 'lock', conflict: null }),
          L('7000000000000000002', '(G) INDIA by hand', { factory: 'Arawali', factory_id: 'F003', lock: 'manual', factory_via: 'manual', conflict: null }),
          L('7000000000000000003', '(G) INDIA new', { factory: 'Arawali', factory_id: 'F003', lock: 'unlocked', factory_via: 'provisional', conflict: null }),
          L('7000000000000000004', '(Q) INDIA odd', { factory: 'Unassigned', factory_id: '', lock: 'unlocked', factory_via: '', conflict: null, unassigned_reason: 'letter_not_in_trip:Q@India Dec 2026' }),
          L('7000000000000000005', '(B) INDIA renamed', { factory: 'Malani', factory_id: 'F001', lock: 'locked', factory_via: 'lock', conflict: { letter: 'B', says_factory_id: 'F002', says_factory: 'Samarth', source: 'title' } }),
        ],
      })),
      exportBatchStatus: vi.fn(async () => ({ batch: null })),
      listingFactories: vi.fn(async () => ({
        source: 'truth',
        listings: [{
          listing_id: '7000000000000000005', state: 'locked', factory_id: 'F001', factory: 'Malani', trip_id: 'T001', trip: 'India Dec 2026',
          letter: 'A', source: 'migration', locked_at: '2026-12-09T10:00:00.000Z', by: 'Brien', via: 'lock', unassigned_reason: '',
          conflict: { letter: 'B', says_factory_id: 'F002', says_factory: 'Samarth', source: 'title' },
          history: [{ factory_id: 'F001', factory: 'Malani', trip: 'India Dec 2026', letter: 'A', source: 'migration', locked_at: '2026-12-09T10:00:00.000Z', by: 'Brien', note: '' }],
        }],
      })),
      factoryTrips: vi.fn(async () => ({ factories: [
        { factory_id: 'F001', name: 'Malani', active: true }, { factory_id: 'F002', name: 'Samarth', active: true },
      ] })),
      changeListingFactory: vi.fn(async (q: { factory_id: string }) => ({
        listing_id: '7000000000000000005', state: 'manual', factory_id: q.factory_id, factory: q.factory_id === 'F002' ? 'Samarth' : 'Malani',
        trip_id: 'T001', trip: 'India Dec 2026', letter: 'B', source: 'manual', locked_at: '', by: 'Brien', via: 'manual', unassigned_reason: '', conflict: null,
      })),
    },
  }
})

vi.mock('../lib/api', async (orig) => {
  const real = await orig<typeof import('../lib/api')>()
  return { ...real, api: { ...real.api, ...h.api } }
})

import Orders from '../orders/Orders'
import { setSkin } from '../lib/skin'

const flush = () => act(async () => { for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0)) })
async function render(admin: boolean) {
  const el = document.createElement('div')
  document.body.appendChild(el)
  await act(async () => {
    createRoot(el).render(
      <AdminContext.Provider value={admin}>
        <Orders shop={{ shop_id: 'HZ', brand: 'HOUZE' } as never} />
      </AdminContext.Provider>,
    )
  })
  await flush()
  return el
}
const button = (root: ParentNode, re: RegExp) =>
  [...root.querySelectorAll('button')].find((b) => re.test((b.getAttribute('aria-label') || b.textContent || '').trim())) as HTMLButtonElement
const click = async (b: HTMLElement) => { await act(async () => { b.click() }); await flush() }

for (const skin of ['classic', 'studio'] as const) {
  describe(`factory chips on the Orders screen (${skin})`, () => {
    beforeEach(() => {
      document.body.innerHTML = ''
      setSkin(skin)
      Object.values(h.api).forEach((f) => f.mockClear())
    })

    it('draws the four states and the conflict badge, one per listing', async () => {
      const el = await render(false)
      const chips = [...el.querySelectorAll('[data-listing-factory-row] [data-chip]')]
      expect(chips.map((c) => [c.getAttribute('data-chip'), c.textContent])).toEqual([
        ['locked', 'Malani'], ['manual', 'Arawali · by hand'], ['provisional', 'Arawali · not locked yet'],
        ['unassigned', 'Unassigned'], ['locked', 'Malani'],
      ])
      const badges = [...el.querySelectorAll('[data-listing-factory-row] [data-conflict]')]
      expect(badges.map((b) => b.textContent)).toEqual(['(B)?'])
      expect(el.querySelector('[data-trip-line]')!.textContent).toBe('Letters of India Dec 2026 · 1 listing not locked yet: exporting locks it')
      expect(el.querySelector('[data-unassigned-why]')!.textContent).toContain("(Q) is not one of India Dec 2026's letters")
    })

    it('a lister sees the history and the conflict, and no Change factory', async () => {
      const el = await render(false)
      await click(button(el, /^Factory: Malani, title says \(B\)\?/))
      const sheet = document.querySelector('[data-listing-factory]')!
      expect(h.api.listingFactories).toHaveBeenCalledWith({ listing_ids: ['7000000000000000005'] })
      expect(sheet.textContent).toContain('The title now says (B), which on India Dec 2026 is Samarth. It stays Malani until you choose.')
      expect(sheet.textContent).toContain('migrated from the Factories table')
      expect(button(sheet, /^Change factory$/)).toBeUndefined()
      expect(button(sheet, /^Change to Samarth$/)).toBeUndefined()
    })

    it('an admin changes it: the confirm says what changes and what does not, and sends what the phone showed', async () => {
      const el = await render(true)
      await click(button(el, /^Factory: Malani, title says \(B\)\?/))
      const sheet = document.querySelector('[data-listing-factory]')!
      await click(button(sheet, /^Change to Samarth$/))
      const confirm = sheet.querySelector('[data-change-confirm]')!
      expect(confirm.textContent).toContain('Future exports and new AWBs use Samarth. Files and AWBs already made keep Malani.')
      await click(button(confirm, /^Change to Samarth$/))
      expect(h.api.changeListingFactory).toHaveBeenCalledWith({ listing_id: '7000000000000000005', factory_id: 'F002', expect_factory_id: 'F001', note: '' })
      expect(sheet.textContent).toContain('Now Samarth.')
      // The Orders figures are read again with the new factory.
      expect(h.api.orderSummary.mock.calls.length).toBeGreaterThan(1)
    })

    it('Keep: a manual row with the same factory, said as such', async () => {
      const el = await render(true)
      await click(button(el, /^Factory: Malani, title says \(B\)\?/))
      const sheet = document.querySelector('[data-listing-factory]')!
      await click(button(sheet, /^Keep Malani$/))
      expect(sheet.querySelector('[data-change-confirm]')!.textContent).toContain('Keep Malani. Recorded by hand')
      await click(button(sheet.querySelector('[data-change-confirm]')!, /^Keep Malani$/))
      expect(h.api.changeListingFactory).toHaveBeenCalledWith(expect.objectContaining({ factory_id: 'F001', expect_factory_id: 'F001' }))
    })
  })
}
