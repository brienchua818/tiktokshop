// @vitest-environment happy-dom
/**
 * The word pad's shared words on this phone: stale-while-revalidate from
 * localStorage, edits shown at once and queued until the backend has them,
 * and every storage touch survives a localStorage that throws.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const wordPad = vi.fn()
const wordPadEdit = vi.fn()
// The word pad is switched off in the app for now (wordpad/flag.ts); these
// tests are about the pad itself, so they run with it on.
vi.mock('./flag', () => ({ WORDPAD_ON: true }))
vi.mock('../lib/api', async (orig) => {
  const real = await orig<typeof import('../lib/api')>()
  return {
    ...real,
    api: {
      ...real.api,
      wordPad: (...a: unknown[]) => wordPad(...a),
      wordPadEdit: (...a: unknown[]) => wordPadEdit(...a),
    },
  }
})

import { ApiError } from '../lib/api'
import { applyOps, defaultConfig } from './logic'
import {
  CACHE_KEY,
  PENDING_KEY,
  editWordPad,
  ensureWordPad,
  flushWordPad,
  getWordPadState,
  readOpenWith,
  rememberWord,
  resetWordPadStore,
  writeOpenWith,
} from './store'

const flush = () => new Promise((r) => setTimeout(r, 0))
const server = (over: Partial<ReturnType<typeof defaultConfig>> = {}) => ({
  ...defaultConfig(),
  version: 7,
  ...over,
})

beforeEach(() => {
  localStorage.clear()
  wordPad.mockReset()
  wordPadEdit.mockReset()
  resetWordPadStore()
})
afterEach(() => vi.restoreAllMocks())

describe('the word pad store', () => {
  it("opens on the suggested words with nothing cached, then adopts and caches the backend's", async () => {
    expect(getWordPadState().config.version).toBe(0)
    const cfg = server({ jump: false })
    wordPad.mockResolvedValue({
      config: cfg,
      model: { start: [['Set of', 3]], next: {}, next2: {} },
    })
    ensureWordPad()
    await flush()
    expect(getWordPadState().config.jump).toBe(false)
    expect(getWordPadState().model.start).toEqual([['Set of', 3]])
    expect(JSON.parse(localStorage.getItem(CACHE_KEY)!).config.version).toBe(7)
  })

  it('the next session opens on the cached copy at once, before the backend answers', () => {
    localStorage.setItem(
      CACHE_KEY,
      JSON.stringify({
        config: server({ jump: false }),
        model: { start: [], next: {}, next2: {} },
      }),
    )
    resetWordPadStore()
    expect(getWordPadState().config.version).toBe(7)
    expect(getWordPadState().config.jump).toBe(false)
  })

  it('asks the backend once a session, not on every open', async () => {
    wordPad.mockResolvedValue({
      config: server(),
      model: { start: [], next: {}, next2: {} },
    })
    ensureWordPad()
    await flush()
    ensureWordPad()
    ensureWordPad()
    await flush()
    expect(wordPad).toHaveBeenCalledTimes(1)
  })

  it('a slow or failed read leaves the pad working, and is asked again on the next open', async () => {
    wordPad.mockRejectedValueOnce(new Error('offline'))
    ensureWordPad()
    await flush()
    expect(getWordPadState().config.tabs).toHaveLength(5)
    wordPad.mockResolvedValue({
      config: server(),
      model: { start: [], next: {}, next2: {} },
    })
    ensureWordPad()
    await flush()
    expect(wordPad).toHaveBeenCalledTimes(2)
  })

  it("an edit shows at once, is sent, and the backend's answer is adopted", async () => {
    const answer = applyOps(server(), [{ op: 'addWord', tab: 'Items', word: 'Kori plate' }]).config
    wordPadEdit.mockResolvedValue({ config: answer, applied: 1, ignored: [] })
    editWordPad([{ op: 'addWord', tab: 'Items', word: 'Kori plate' }])
    expect(getWordPadState().config.tabs[0]!.w).toContain('Kori plate')
    await flush()
    await flush()
    expect(wordPadEdit).toHaveBeenCalledWith(0, [
      { op: 'addWord', tab: 'Items', word: 'Kori plate', id: expect.stringMatching(/^[A-Za-z0-9_-]{6,64}$/) },
    ])
    expect(getWordPadState().pending).toEqual([])
    expect(getWordPadState().base.version).toBe(8)
    expect(JSON.parse(localStorage.getItem(PENDING_KEY)!)).toEqual([])
  })

  it('a failed send keeps the edit queued in localStorage and sends it on the next open', async () => {
    wordPadEdit.mockRejectedValueOnce(new ApiError(0, 'Timed out', 'TIMEOUT'))
    editWordPad([{ op: 'addWord', tab: 'Items', word: 'Kori plate' }])
    await flush()
    expect(getWordPadState().pending).toHaveLength(1)
    expect(JSON.parse(localStorage.getItem(PENDING_KEY)!)).toHaveLength(1)
    // A new session: the queue is read back, shown, and sent again.
    resetWordPadStore()
    expect(getWordPadState().config.tabs[0]!.w).toContain('Kori plate')
    wordPad.mockResolvedValue({
      config: server(),
      model: { start: [], next: {}, next2: {} },
    })
    wordPadEdit.mockResolvedValue({
      config: applyOps(server(), [{ op: 'addWord', tab: 'Items', word: 'Kori plate' }]).config,
      applied: 1,
      ignored: [],
    })
    ensureWordPad()
    await flush()
    await flush()
    await flush()
    expect(wordPadEdit).toHaveBeenCalledTimes(2)
    expect(getWordPadState().pending).toEqual([])
  })

  it('also retries when the phone comes back online', async () => {
    wordPadEdit.mockRejectedValueOnce(new Error('offline'))
    editWordPad([{ op: 'removeWord', tab: 'Items', word: 'Rug' }])
    await flush()
    wordPadEdit.mockResolvedValue({
      config: server(),
      applied: 1,
      ignored: [],
    })
    window.dispatchEvent(new Event('online'))
    await flush()
    await flush()
    expect(wordPadEdit).toHaveBeenCalledTimes(2)
    expect(getWordPadState().pending).toEqual([])
  })

  it('an edit the backend refuses by its rules is dropped and said, not retried for ever', async () => {
    wordPadEdit.mockRejectedValueOnce(new ApiError(500, 'The word pad would be 9100 characters', 'TS-WPD-13'))
    editWordPad([{ op: 'addWord', tab: 'Items', word: 'Kori plate' }])
    await flush()
    await flush()
    expect(getWordPadState().pending).toEqual([])
    expect(getWordPadState().config.tabs[0]!.w).not.toContain('Kori plate')
    expect(getWordPadState().refused).toMatch(/TS-WPD-13/)
  })

  it('an edit with a word over the limit is said and never queued, so the rest of the queue is safe', async () => {
    wordPadEdit.mockResolvedValue({ config: server(), applied: 1, ignored: [] })
    editWordPad([
      { op: 'addWord', tab: 'Style', word: 'Supercalifragilisticexpialidocious' },
      { op: 'addWord', tab: 'Colour', word: 'teal' },
    ])
    expect(getWordPadState().refused).toMatch(/longer than 30 characters/)
    expect(getWordPadState().pending.map((o) => (o as { word: string }).word)).toEqual(['teal'])
    expect(getWordPadState().config.tabs.some((t) => t.w.includes('Supercalifragilisticexpialidocious'))).toBe(false)
    await flush()
    expect(wordPadEdit.mock.calls[0]![1].map((o: { word: string }) => o.word)).toEqual(['teal'])
    editWordPad([{ op: 'addWord', tab: 'Colour', word: '   ' }])
    expect(getWordPadState().refused).toMatch(/empty word/)
  })

  it('a batch refused for one op\'s text (TS-WPD-01 to -03) drops only that op and sends the rest again', async () => {
    // A queue saved before ops were checked on the way in.
    localStorage.setItem(
      PENDING_KEY,
      JSON.stringify([
        { op: 'addWord', tab: 'Colour', word: 'teal', id: 'a' },
        { op: 'addWord', tab: 'Style', word: 'Supercalifragilisticexpialidocious', id: 'b' },
        { op: 'addWord', tab: 'Material', word: 'terracotta', id: 'c' },
      ]),
    )
    resetWordPadStore()
    wordPadEdit.mockImplementation(async (_v: number, ops: { word: string }[]) => {
      if (ops.some((o) => o.word.length > 30)) throw new ApiError(400, 'The word is longer than 30 characters.', 'TS-WPD-02')
      return { config: applyOps(server(), ops as never).config, applied: ops.length, ignored: [] }
    })
    await flushWordPad()
    await flush()
    expect(wordPadEdit).toHaveBeenCalledTimes(2)
    expect(wordPadEdit.mock.calls[1]![1].map((o: { id: string }) => o.id)).toEqual(['a', 'c'])
    const s = getWordPadState()
    expect(s.pending).toEqual([])
    expect(s.refused).toMatch(/TS-WPD-02/)
    expect(s.config.tabs.find((t) => t.n === 'Colour')!.w).toContain('teal')
    expect(s.config.tabs.find((t) => t.n === 'Material')!.w).toContain('terracotta')
  })

  it('a save or read failure on the backend (TS-WPD-21, TS-WPD-24) keeps the edit queued, with its id', async () => {
    for (const code of ['TS-WPD-21', 'TS-WPD-24']) {
      localStorage.clear()
      wordPadEdit.mockReset()
      resetWordPadStore()
      wordPadEdit.mockRejectedValueOnce(new ApiError(500, 'Could not save the word pad', code))
      editWordPad([{ op: 'addWord', tab: 'Items', word: 'Kori plate' }])
      await flush()
      await flush()
      const pending = getWordPadState().pending
      expect(pending).toHaveLength(1)
      expect(getWordPadState().config.tabs[0]!.w).toContain('Kori plate')
      // The resend carries the same id, so the backend can skip it if the
      // first send did land.
      const id = pending[0]!.id
      wordPadEdit.mockResolvedValue({ config: server(), applied: 1, ignored: [] })
      await flushWordPad()
      expect(wordPadEdit.mock.calls[1]![1][0].id).toBe(id)
    }
  })

  it("a read that answers after an edit's reply with an older config does not replace the newer one", async () => {
    let answerRead: (v: unknown) => void = () => {}
    wordPad.mockReturnValue(new Promise((r) => (answerRead = r)))
    ensureWordPad()
    const v9 = applyOps(server({ version: 8 }), [{ op: 'addWord', tab: 'Items', word: 'kori' }]).config
    wordPadEdit.mockResolvedValue({ config: v9, applied: 1, ignored: [] })
    editWordPad([{ op: 'addWord', tab: 'Items', word: 'kori' }])
    await flush()
    await flush()
    expect(getWordPadState().base.version).toBe(9)
    // The read was taken before the edit saved: version 8, no "kori".
    answerRead({ config: server({ version: 8 }), model: { start: [['Rug', 4]], next: {}, next2: {} } })
    await flush()
    await flush()
    expect(getWordPadState().base.version).toBe(9)
    expect(getWordPadState().config.tabs[0]!.w).toContain('kori')
    expect(getWordPadState().model.start).toEqual([['Rug', 4]])
    // Nor does the backend's fallback (the suggested set at version 0).
    resetWordPadStore()
    wordPad.mockResolvedValue({ config: defaultConfig(), model: { start: [], next: {}, next2: {} } })
    ensureWordPad()
    await flush()
    await flush()
    expect(getWordPadState().base.version).toBe(9)
  })

  it('works when localStorage throws on every call: nothing breaks, the pad has its words', async () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('SecurityError')
    })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError')
    })
    resetWordPadStore()
    expect(getWordPadState().config.tabs).toHaveLength(5)
    expect(readOpenWith()).toBe('keyboard')
    expect(() => writeOpenWith('pad')).not.toThrow()
    expect(() => rememberWord('kori')).not.toThrow()
    wordPadEdit.mockResolvedValue({
      config: server(),
      applied: 1,
      ignored: [],
    })
    expect(() => editWordPad([{ op: 'setJump', value: false }])).not.toThrow()
    await flushWordPad()
  })

  it('a cached value that is not a config is ignored', () => {
    localStorage.setItem(CACHE_KEY, '{"config": {"tabs": "nope"}}')
    localStorage.setItem(PENDING_KEY, 'not json')
    resetWordPadStore()
    expect(getWordPadState().config.tabs).toHaveLength(5)
    expect(getWordPadState().pending).toEqual([])
  })

  it('"Name field opens with" is this device\'s, keyboard unless chosen', () => {
    expect(readOpenWith()).toBe('keyboard')
    writeOpenWith('pad')
    expect(readOpenWith()).toBe('pad')
    localStorage.setItem('tikshop.wordpad.open', '"banana"')
    expect(readOpenWith()).toBe('keyboard')
  })
})
