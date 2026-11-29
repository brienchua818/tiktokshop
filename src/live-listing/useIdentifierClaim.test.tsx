// @vitest-environment happy-dom
/** Claims on a slow connection: only the latest answer counts, and never backwards (29 Nov). */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act } from 'react'
import { createRoot } from 'react-dom/client'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const { reserve } = vi.hoisted(() => ({ reserve: vi.fn() }))
vi.mock('../lib/api', async (orig) => {
  const real = await orig<typeof import('../lib/api')>()
  return { ...real, api: { ...real.api, reserveIdentifier: reserve } }
})
import { useIdentifierClaim } from './useIdentifierClaim'

type Hook = ReturnType<typeof useIdentifierClaim>
function deferred<T>() {
  let resolve!: (v: T) => void, reject!: (e: unknown) => void
  const promise = new Promise<T>((a, b) => { resolve = a; reject = b })
  return { promise, resolve, reject }
}
async function mount(localSeq = 1) {
  const out: { h: Hook | null } = { h: null }
  function Probe() { out.h = useIdentifierClaim('L1', 'A', localSeq); return null }
  const el = document.createElement('div')
  await act(async () => createRoot(el).render(<Probe />))
  return out
}
const at = (seq: number) => ({ identifier: 'A' + seq, prefix: 'A', seq })

describe('useIdentifierClaim', () => {
  beforeEach(() => reserve.mockReset())

  it('a late answer to an older claim does not overwrite a newer one', async () => {
    const slow = deferred<ReturnType<typeof at>>()
    reserve.mockReturnValueOnce(slow.promise).mockResolvedValueOnce(at(12))
    const out = await mount()
    let first!: Promise<void>
    await act(async () => { first = out.h!.claim() })
    await act(async () => { await out.h!.claim(11) })
    expect(out.h!.claimed).toEqual({ prefix: 'A', seq: 12 })
    await act(async () => { slow.resolve(at(10)); await first })
    expect(out.h!.claimed).toEqual({ prefix: 'A', seq: 12 })
  })

  it('nor does an older claim timing out', async () => {
    const slow = deferred<ReturnType<typeof at>>()
    reserve.mockReturnValueOnce(slow.promise).mockResolvedValueOnce(at(12))
    const out = await mount()
    let first!: Promise<void>
    await act(async () => { first = out.h!.claim() })
    await act(async () => { await out.h!.claim(11) })
    await act(async () => { slow.reject(new Error('timed out after 30s')); await first })
    expect(out.h!.claimed).toEqual({ prefix: 'A', seq: 12 })
  })

  it('never moves the number backwards', async () => {
    reserve.mockResolvedValueOnce(at(9)).mockResolvedValueOnce(at(7))
    const out = await mount()
    await act(async () => { await out.h!.claim() })
    await act(async () => { await out.h!.claim() })
    expect(out.h!.claimed?.seq).toBe(9)
  })

  it("sends the phone's own number, or the one past a save, whichever is higher", async () => {
    reserve.mockResolvedValue(at(5))
    const out = await mount(4)
    await act(async () => { await out.h!.claim() })
    expect(reserve).toHaveBeenLastCalledWith('L1', 'A', 4)
    await act(async () => { await out.h!.claim(8) })
    expect(reserve).toHaveBeenLastCalledWith('L1', 'A', 8)
  })

  it('the latest claim failing falls back to the local number', async () => {
    reserve.mockRejectedValueOnce(new Error('No connection'))
    const out = await mount()
    await act(async () => { await out.h!.claim() })
    expect(out.h!.claimed).toBeNull()
  })
})
