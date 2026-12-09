import { describe, it, expect } from 'vitest'
import type { ExportBatch, ExportJob, ExportStep, OrderSummary } from '../lib/api'
import {
  drainBatch,
  exportFactoriesLabel,
  factoryGroups,
  progressText,
  secondsText,
  MAX_LOST_REPLIES,
  STALE_RUN_MS,
  onlyDeadRunning,
} from './factories'

const listing = (id: string, factory: string | undefined, units: number) => ({
  listing_id: id, product_name: id, order_count: 1, units, unsold_units: 0, revenue: 1, latest_order_sgt: '',
  ...(factory === undefined ? {} : { factory }),
})
const summary = (listings: ReturnType<typeof listing>[], names?: string[]): OrderSummary => ({
  from: '', to: '', total_orders: 0, total_units: 0, total_revenue: 0, listings,
  ...(names ? { factories: { names, source: 'sheet' as const } } : {}),
})

function job(over: Partial<ExportJob> = {}): ExportJob {
  return {
    index: 0, factory: 'Arawali', listing_ids: ['1'], status: 'queued', attempts: 0, name: 'n', url: '', error: '', code: '',
    elapsed_s: null, photos_placed: null, photos_missing: null, photos_skipped: null, listings: null, units: null,
    started_at: '', finished_at: '', ...over,
  }
}
function batch(jobs: ExportJob[]): ExportBatch {
  const n = (s: string) => jobs.filter((j) => j.status === s).length
  return {
    batch_id: 'B1', shop_id: 'HZ', window: { from_date: '2026-12-03', from_time: '00:00', to_date: '2026-12-08', to_time: '23:59' },
    requester: 'Brien', created_at: '', folder_url: 'https://drive/f', folder: 'Exports', reconciliation: null,
    total: jobs.length, done: n('done'), failed: n('failed'), queued: n('queued'), running: n('running'),
    finished: !jobs.some((j) => j.status === 'queued' || j.status === 'running'),
    jobs: jobs.map((j, i) => ({ ...j, index: i })),
  }
}

describe('factory groups', () => {
  it('groups by the backend\'s factory, in the table\'s order, Unassigned last', () => {
    const g = factoryGroups(summary([
      listing('L1', 'Malani', 3), listing('L2', 'Unassigned', 1), listing('L3', 'Arawali', 10),
      listing('L4', 'Arawali', 5), listing('', 'Arawali', 2),
    ], ['Malani', 'Samarth', 'Arawali']))!
    expect(g.groups.map((x) => [x.name, x.listing_ids, x.units])).toEqual([
      ['Malani', ['L1'], 3], ['Arawali', ['L3', 'L4'], 15], ['Unassigned', ['L2'], 1],
    ])
    expect(g.loose).toBe(1)
  })

  it('is null for a backend that sends no factories, so no chips are drawn', () => {
    expect(factoryGroups(summary([listing('L1', undefined, 3)]))).toBeNull()
    expect(factoryGroups(null)).toBeNull()
  })
})

describe('words', () => {
  it('says how many files the press makes', () => {
    expect(exportFactoriesLabel(3)).toBe('Export 3 factories → 3 files')
    expect(exportFactoriesLabel(1)).toBe('Export 1 factory → 1 file')
    expect(exportFactoriesLabel(0)).toBe('Choose factories to export')
  })

  it('reads "Factory 3 of 8: Arawali ✓ 2 done" while one is building', () => {
    const jobs = [job({ status: 'done' }), job({ status: 'done' }), job({ status: 'running', factory: 'Arawali' })]
      .concat(Array.from({ length: 5 }, () => job()))
    expect(progressText(batch(jobs))).toBe('Factory 3 of 8: Arawali ✓ 2 done')
    expect(progressText(batch([job({ status: 'done' }), job({ status: 'failed' })]))).toBe('1 of 2 files saved · 1 failed')
    expect(progressText(batch([job({ status: 'done' }), job({ factory: 'Malani' })]))).toBe('Waiting to build Malani · ✓ 1 of 2 done')
  })

  it('times', () => {
    expect([secondsText(54), secondsText(130), secondsText(null)]).toEqual(['54s', '2m 10s', ''])
  })
})

describe('draining the queue', () => {
  const deps = (steps: (ExportStep | Error)[], statuses: ExportBatch[] = []) => {
    const seen: ExportBatch[] = []
    const waits: number[] = []
    let runs = 0
    let asks = 0
    return {
      seen, waits, runs: () => runs, asks: () => asks,
      d: {
        run: async () => {
          const s = steps[runs++]
          if (!s) throw new Error('ran past the script')
          if (s instanceof Error) throw s
          return s
        },
        status: async () => ({ batch: statuses[Math.min(asks++, statuses.length - 1)] ?? null }),
        onBatch: (b: ExportBatch) => seen.push(b),
        alive: () => true,
        wait: async (ms: number) => { waits.push(ms) },
      },
    }
  }

  it('builds back to back until nothing is left', async () => {
    const b1 = batch([job({ status: 'done' }), job()])
    const b2 = batch([job({ status: 'done' }), job({ status: 'done' })])
    const t = deps([{ state: 'ran', batch: b1, ok: true }, { state: 'ran', batch: b2, ok: true }, { state: 'empty', batch: b2 }])
    expect(await drainBatch('B1', t.d)).toBe('finished')
    expect(t.runs()).toBe(3)
    expect(t.waits).toEqual([])
    expect(t.seen.at(-1)!.done).toBe(2)
  })

  it('while another run holds the job, only reads the status, then claims again', async () => {
    const running = batch([job({ status: 'running' }), job()])
    const freed = batch([job({ status: 'done' }), job()])
    const all = batch([job({ status: 'done' }), job({ status: 'done' })])
    const t = deps([{ state: 'busy', batch: running }, { state: 'ran', batch: all, ok: true }, { state: 'empty', batch: all }], [running, freed])
    expect(await drainBatch('B1', t.d)).toBe('finished')
    expect(t.asks()).toBe(2)
    expect(t.runs()).toBe(3)
  })

  it('a run that died is claimed again by the phone, not waited on for ever', async () => {
    const now = Date.parse('2026-12-09T12:00:00Z')
    const dead = batch([job({ status: 'running', started_at: new Date(now - STALE_RUN_MS - 1000).toISOString() }), job()])
    const all = batch([job({ status: 'done' }), job({ status: 'done' })])
    // The status keeps saying "running" (only a claim resets a dead run).
    const t = deps([{ state: 'busy', batch: dead }, { state: 'ran', batch: all, ok: true }, { state: 'empty', batch: all }], [dead])
    expect(await drainBatch('B1', { ...t.d, now: () => now })).toBe('finished')
    expect(t.asks()).toBe(1)
    expect(t.runs()).toBe(3)
  })

  it('tells a dead run from a live one', () => {
    const now = Date.parse('2026-12-09T12:00:00Z')
    const at = (ms: number) => new Date(now - ms).toISOString()
    expect(onlyDeadRunning(batch([job({ status: 'running', started_at: at(60_000) })]), now)).toBe(false)
    expect(onlyDeadRunning(batch([job({ status: 'running', started_at: at(STALE_RUN_MS + 1) })]), now)).toBe(true)
    expect(onlyDeadRunning(batch([job({ status: 'running', started_at: '' })]), now)).toBe(false)
    expect(onlyDeadRunning(batch([job({ status: 'queued' })]), now)).toBe(false)
  })

  it('a lost reply is asked about, never assumed; it stops after a few and leaves it to the timer', async () => {
    const t = deps(Array.from({ length: MAX_LOST_REPLIES }, () => new Error('timeout')), [batch([job({ status: 'running' })])])
    expect(await drainBatch('B1', t.d)).toBe('lost')
    expect(t.runs()).toBe(MAX_LOST_REPLIES)
    expect(t.asks()).toBe(MAX_LOST_REPLIES - 1)
  })

  it('a lost reply whose batch turns out finished ends there', async () => {
    const t = deps([new Error('timeout')], [batch([job({ status: 'done' })])])
    expect(await drainBatch('B1', t.d)).toBe('finished')
  })

  it('stops when the screen goes', async () => {
    const t = deps([])
    expect(await drainBatch('B1', { ...t.d, alive: () => false })).toBe('gone')
    expect(t.runs()).toBe(0)
  })
})
