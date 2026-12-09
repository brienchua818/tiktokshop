// @vitest-environment happy-dom
/**
 * Export by factory (Brien, 9 Dec): chips grouped by the backend's factory,
 * one press queues one file per factory, and the screen builds them back to
 * back with its progress in one line. Classic and Studio both.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { ExportBatch, ExportJob } from '../lib/api'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const h = vi.hoisted(() => {
  const job = (over: Record<string, unknown> = {}) => ({
    index: 0, factory: 'Arawali', listing_ids: ['L1'], status: 'queued', attempts: 0, name: 'n', url: '', error: '', code: '',
    elapsed_s: null, photos_placed: null, photos_missing: null, photos_skipped: null, listings: null, units: null,
    started_at: '', finished_at: '', ...over,
  })
  const batch = (jobs: ReturnType<typeof job>[], id = 'B1') => {
    const n = (s: string) => jobs.filter((j) => j.status === s).length
    return {
      batch_id: id, shop_id: 'HZ', window: { from_date: '2026-12-03', from_time: '00:00', to_date: '2026-12-08', to_time: '23:59' },
      requester: 'Brien', created_at: '', folder_url: 'https://drive/folder', folder: 'Exports', reconciliation: null,
      total: jobs.length, done: n('done'), failed: n('failed'), queued: n('queued'), running: n('running'),
      finished: !jobs.some((j) => j.status === 'queued' || j.status === 'running'),
      jobs: jobs.map((j, i) => ({ ...j, index: i })),
    }
  }
  const listing = (id: string, name: string, factory: string, units: number) => ({
    listing_id: id, product_name: name, units, order_count: 2, unsold_units: 0, revenue: 30, latest_order_sgt: '', factory,
  })
  return {
    job, batch,
    state: { status: null as unknown, steps: [] as unknown[] },
    api: {
      orderSummary: vi.fn(async () => ({
        from: '', to: '', total_orders: 3, total_units: 9, total_revenue: 90,
        factories: { names: ['Malani', 'Arawali', 'Door Knob'], source: 'sheet' },
        listings: [
          listing('L1', '(G) INDIA', 'Arawali', 10), listing('L2', '(E) INDIA', 'Arawali', 5),
          listing('L3', '(A) INDIA', 'Malani', 4), listing('L4', 'Bowl', 'Unassigned', 1),
          listing('', 'loose', 'Unassigned', 1),
        ],
      })),
      exportBatchStatus: vi.fn(async (_q: unknown) => ({ batch: null as unknown })),
      queueFactoryExports: vi.fn(async (_b: unknown) => ({}) as unknown),
      runNextExportJob: vi.fn(async (_id: string) => ({ state: 'empty', batch: null }) as unknown),
      retryExportJobs: vi.fn(async (_id: string, _f?: string[]) => ({}) as unknown),
    },
  }
})

vi.mock('../lib/api', async (orig) => {
  const real = await orig<typeof import('../lib/api')>()
  return { ...real, api: { ...real.api, ...h.api } }
})

import Orders from './Orders'
import { setSkin } from '../lib/skin'

async function render() {
  const el = document.createElement('div')
  document.body.appendChild(el)
  await act(async () => {
    createRoot(el).render(<Orders shop={{ shop_id: 'HZ', brand: 'HOUZE' } as never} />)
  })
  await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
  return el
}
const flush = () => act(async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0)) })
const chip = (el: HTMLElement, name: RegExp) =>
  [...el.querySelectorAll('[aria-label="Factories"] button')].find((b) => name.test(b.getAttribute('aria-label') || b.textContent || '')) as HTMLButtonElement
const go = (el: HTMLElement) =>
  [...el.querySelectorAll('[data-factory-export] button')].find((b) => /^(Export \d+ factor|Choose factories|Building|Checking)/.test(b.textContent ?? '')) as HTMLButtonElement
const panel = (el: HTMLElement) => el.querySelector('[data-export-progress]') as HTMLElement | null

for (const skin of ['classic', 'studio'] as const) {
  describe(`export by factory (${skin})`, () => {
    beforeEach(() => {
      document.body.innerHTML = ''
      setSkin(skin)
      Object.values(h.api).forEach((f) => f.mockClear())
      h.api.exportBatchStatus.mockReset().mockImplementation(async () => ({ batch: null }))
      h.api.runNextExportJob.mockReset().mockImplementation(async () => ({ state: 'empty', batch: null }))
      h.api.queueFactoryExports.mockReset()
      h.api.retryExportJobs.mockReset()
    })

    it('draws a chip per factory with listing count and units, Unassigned last with its count', async () => {
      const el = await render()
      const names = [...el.querySelectorAll('[aria-label="Factories"] button')].map((b) => b.textContent)
      expect(names).toEqual(['All3 factories', 'Malani1 listing · 4 units', 'Arawali2 listings · 15 units', 'Unassigned (1)1 listing · 1 unit'])
      expect(el.textContent).toContain('1 line has no listing id')
      expect(go(el).disabled).toBe(true)
      expect(go(el).textContent).toBe('Choose factories to export')
    })

    it('multi-selects, All toggles every factory, and the button says how many files', async () => {
      const el = await render()
      await act(async () => { chip(el, /^Arawali/).click() })
      expect(chip(el, /^Arawali/).getAttribute('aria-pressed')).toBe('true')
      expect(go(el).textContent).toBe('Export 1 factory → 1 file')
      await act(async () => { chip(el, /^Unassigned/).click() })
      expect(go(el).textContent).toBe('Export 2 factories → 2 files')
      await act(async () => { chip(el, /^All/).click() })
      expect(go(el).textContent).toBe('Export 3 factories → 3 files')
      await act(async () => { chip(el, /^All/).click() })
      expect(go(el).textContent).toBe('Choose factories to export')
    })

    it('queues the chosen factories in chip order, then builds them back to back with progress', async () => {
      const queued = h.batch([h.job({ factory: 'Malani' }), h.job({ factory: 'Arawali' })])
      const one = h.batch([h.job({ factory: 'Malani', status: 'done', url: 'https://drive/m', units: 4, listings: 1, elapsed_s: 54 }), h.job({ factory: 'Arawali', status: 'running' })])
      const two = h.batch([h.job({ factory: 'Malani', status: 'done', url: 'https://drive/m' }), h.job({ factory: 'Arawali', status: 'done', url: 'https://drive/a', photos_skipped: 6 })])
      h.api.queueFactoryExports.mockImplementation(async () => queued)
      // The second file is held, so the screen can be read while it builds.
      let release: () => void = () => {}
      const held = new Promise<void>((r) => { release = r })
      const steps = [{ state: 'ran', batch: one, ok: true }, { state: 'ran', batch: two, ok: true }, { state: 'empty', batch: two }]
      let i = 0
      h.api.runNextExportJob.mockImplementation(async () => {
        if (i === 1) await held
        return steps[i++]!
      })
      const el = await render()
      await act(async () => { chip(el, /^Arawali/).click() })
      await act(async () => { chip(el, /^Malani/).click() })
      await act(async () => { go(el).click() })
      await flush()
      const seenMid = panel(el)?.querySelector('[role="status"]')?.textContent ?? ''
      await act(async () => { release() })
      await flush()
      const sent = h.api.queueFactoryExports.mock.calls[0]![0] as { factories: string[]; shop_id: string }
      expect(sent.factories).toEqual(['Malani', 'Arawali'])
      expect(sent.shop_id).toBe('HZ')
      expect(h.api.runNextExportJob).toHaveBeenCalledTimes(3)
      expect(h.api.runNextExportJob.mock.calls.every((c) => c[0] === 'B1')).toBe(true)
      expect(seenMid).toBe('Factory 2 of 2: Arawali ✓ 1 done')
      const p = panel(el)!
      expect(p.querySelector('[role="status"]')!.textContent).toBe('2 of 2 files saved')
      expect([...p.querySelectorAll('a')].map((a) => a.getAttribute('href'))).toEqual(['https://drive/m', 'https://drive/a', 'https://drive/folder'])
      expect(p.textContent).toContain('6 photos skipped to save in time')
    })

    it('rebuild this one sends that factory; retry failed sends none', async () => {
      const b = h.batch([h.job({ factory: 'Malani', status: 'failed', code: 'TS-EXP-04', error: 'No orders' }), h.job({ factory: 'Arawali', status: 'done', url: 'u', photos_skipped: 3 })])
      h.api.exportBatchStatus.mockImplementation(async () => ({ batch: b }))
      h.api.retryExportJobs.mockImplementation(async () => b)
      const el = await render()
      await flush()
      const p = panel(el)!
      expect(p.textContent).toContain('Failed [TS-EXP-04]: No orders')
      const rebuild = p.querySelector('[aria-label="Rebuild Arawali"]') as HTMLButtonElement
      await act(async () => { rebuild.click() })
      expect(h.api.retryExportJobs.mock.calls[0]).toEqual(['B1', ['Arawali']])
      const retry = [...p.querySelectorAll('button')].find((x) => x.textContent === 'Retry 1 failed') as HTMLButtonElement
      await act(async () => { retry.click() })
      expect(h.api.retryExportJobs.mock.calls[1]).toEqual(['B1', undefined])
    })

    it('a batch left building is picked up on opening the screen, and the button waits for it', async () => {
      const left = h.batch([h.job({ factory: 'Malani', status: 'done' }), h.job({ factory: 'Arawali' })])
      const done = h.batch([h.job({ factory: 'Malani', status: 'done' }), h.job({ factory: 'Arawali', status: 'done' })])
      h.api.exportBatchStatus.mockImplementation(async () => ({ batch: left }))
      let resolve: (v: unknown) => void = () => {}
      h.api.runNextExportJob.mockImplementationOnce(() => new Promise((r) => { resolve = r }))
      const el = await render()
      await flush()
      expect(h.api.exportBatchStatus.mock.calls[0]![0]).toEqual({ shop_id: 'HZ' })
      expect(h.api.runNextExportJob).toHaveBeenCalledWith('B1')
      await act(async () => { chip(el, /^Malani/).click() })
      expect(go(el).disabled).toBe(true)
      expect(go(el).textContent).toBe('Building the files below…')
      h.api.runNextExportJob.mockImplementation(async () => ({ state: 'empty', batch: done }))
      await act(async () => { resolve({ state: 'ran', batch: done, ok: true }) })
      await flush()
      expect(go(el).disabled).toBe(false)
    })

    it('an older backend (no factories on the summary) gets no chips and is never asked for a batch', async () => {
      h.api.orderSummary.mockImplementationOnce(async () => ({
        from: '', to: '', total_orders: 1, total_units: 1, total_revenue: 1, factories: undefined as never,
        listings: [{ listing_id: 'L1', product_name: 'x', units: 1, order_count: 1, unsold_units: 0, revenue: 1, latest_order_sgt: '' } as never],
      }))
      const el = await render()
      expect(el.querySelector('[data-factory-export]')).toBeNull()
      expect(h.api.exportBatchStatus).not.toHaveBeenCalled()
    })
  })
}

// Types used above, so the fixtures cannot drift from the client's own.
export type _Fixture = [ExportBatch, ExportJob]
