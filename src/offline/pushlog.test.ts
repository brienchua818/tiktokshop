// @vitest-environment happy-dom
/**
 * The push attempt log (3 Dec, India): enough on the device, and in the
 * backend Log, to say afterwards whether a stall was the wifi, the server or
 * iOS pausing the app.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import {
  CLIENT_LOG_BATCH, CLIENT_LOG_EVERY_MS, PUSH_LOG_KEY, PUSH_LOG_MAX, readPushLog, recordPush, reportFailures,
  resetPushLogForTests, unsentFailures, type PushLogEntry,
} from './pushlog'

const entry = (t: number, outcome: PushLogEntry['outcome'] = 'timeout'): PushLogEntry => ({
  t, action: 'pushSku', identifier: `A${t}`, ms: 120_000, outcome, probe: 'server-slow', online: true, visibility: 'visible',
})

beforeEach(() => resetPushLogForTests())

describe('the ring buffer', () => {
  it(`keeps the newest ${PUSH_LOG_MAX} attempts`, () => {
    for (let t = 1; t <= PUSH_LOG_MAX + 7; t++) recordPush(entry(t))
    const log = readPushLog()
    expect(log).toHaveLength(PUSH_LOG_MAX)
    expect(log[0]!.t).toBe(8)
    expect(log.at(-1)!.t).toBe(PUSH_LOG_MAX + 7)
  })

  it('keeps an error short', () => {
    recordPush({ ...entry(1), error: 'x'.repeat(1000) })
    expect(readPushLog()[0]!.error).toHaveLength(160)
  })

  it('storage that throws or holds junk is never a failure', () => {
    localStorage.setItem(PUSH_LOG_KEY, '{not json')
    expect(readPushLog()).toEqual([])
    const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError')
    })
    expect(() => recordPush(entry(1))).not.toThrow()
    spy.mockRestore()
  })
})

describe('reporting failures to the backend', () => {
  it(`sends only failures, at most ${CLIENT_LOG_BATCH}, and not the same ones twice`, async () => {
    for (let t = 1; t <= 30; t++) recordPush(entry(t, t % 2 ? 'timeout' : 'ok'))
    expect(unsentFailures()).toHaveLength(15)
    for (let t = 31; t <= 40; t++) recordPush(entry(t, 'offline'))
    const send = vi.fn(async () => ({ ok: true }))
    expect(await reportFailures(send, 1_000_000)).toBe(true)
    const sent = (send.mock.calls[0] as unknown as [PushLogEntry[]])[0]
    expect(sent).toHaveLength(CLIENT_LOG_BATCH)
    expect(sent.every((e) => e.outcome !== 'ok')).toBe(true)
    expect(sent.at(-1)!.t).toBe(40)
    expect(unsentFailures()).toEqual([])
  })

  it(`no more than once every ${CLIENT_LOG_EVERY_MS / 1000} s`, async () => {
    const send = vi.fn(async () => ({ ok: true }))
    recordPush(entry(1))
    await reportFailures(send, 1_000_000)
    recordPush(entry(2))
    expect(await reportFailures(send, 1_000_000 + CLIENT_LOG_EVERY_MS - 1)).toBe(false)
    expect(await reportFailures(send, 1_000_000 + CLIENT_LOG_EVERY_MS)).toBe(true)
    expect(send).toHaveBeenCalledTimes(2)
  })

  it('a report that fails is kept for the next one, and never throws', async () => {
    recordPush(entry(1))
    expect(await reportFailures(async () => { throw new Error('no connection') }, 1_000_000)).toBe(false)
    expect(unsentFailures()).toHaveLength(1)
  })

  it('turned away by the backend\'s rate limit (another device, or a reload), the entries stay unsent', async () => {
    recordPush(entry(1))
    recordPush(entry(2))
    const limited = vi.fn(async () => ({ ok: true, logged: 0, limited: true }))
    expect(await reportFailures(limited, 1_000_000)).toBe(false)
    expect(unsentFailures()).toHaveLength(2)
    const send = vi.fn(async () => ({ ok: true, logged: 2 }))
    expect(await reportFailures(send, 1_000_000 + CLIENT_LOG_EVERY_MS)).toBe(true)
    expect((send.mock.calls[0] as unknown as [PushLogEntry[]])[0]).toHaveLength(2)
    expect(unsentFailures()).toEqual([])
  })

  it('nothing to report sends nothing', async () => {
    recordPush(entry(1, 'ok'))
    const send = vi.fn(async () => ({}))
    expect(await reportFailures(send, 1_000_000)).toBe(false)
    expect(send).not.toHaveBeenCalled()
  })
})
