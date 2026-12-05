import { useSyncExternalStore } from 'react'
import { api, ApiError } from '../lib/api'
import { WORDPAD_ON } from './flag'
import {
  applyOps,
  defaultConfig,
  EMPTY_MODEL,
  isConfig,
  isModel,
  LIMITS,
  type WordPadConfig,
  type WordPadModel,
  type WordPadOp,
} from './logic'

/**
 * The word pad's shared words, as this phone knows them.
 *
 * Never in the way of listing: the pad opens on this phone's last copy (or
 * the suggested words) at once, and the backend's answer replaces it when it
 * comes — once a session, stale-while-revalidate. An edit shows here at once
 * and is queued in localStorage; the queue is sent now, and again on the next
 * open or when the phone comes back online, until the backend has it. The
 * backend merges each op into what is stored then, so a queued edit sent late
 * cannot overwrite somebody else's.
 *
 * Every localStorage touch is wrapped: a private window, full storage or a
 * blocked site throws, and the pad must still work.
 */

export const CACHE_KEY = 'tikshop.wordpad.cache'
export const PENDING_KEY = 'tikshop.wordpad.pending'
export const OPEN_KEY = 'tikshop.wordpad.open'
export const RECENT_KEY = 'tikshop.wordpad.recent'

export function readStored<T>(key: string, fallback: T, valid: (x: unknown) => boolean): T {
  try {
    const raw = localStorage.getItem(key)
    if (raw === null) return fallback
    const v: unknown = JSON.parse(raw)
    return valid(v) ? (v as T) : fallback
  } catch {
    return fallback
  }
}

export function writeStored(key: string, value: unknown): boolean {
  try {
    localStorage.setItem(key, JSON.stringify(value))
    return true
  } catch {
    return false
  }
}

export interface WordPadState {
  /** What the backend last said (or this phone's copy of it). */
  base: WordPadConfig
  /** `base` with this phone's unsent edits on top: what the pad shows. */
  config: WordPadConfig
  model: WordPadModel
  pending: WordPadOp[]
  /** The backend refused an edit outright, said once. */
  refused: string
}

function initial(): WordPadState {
  const cached = readStored<{ config?: unknown; model?: unknown } | null>(
    CACHE_KEY,
    null,
    (x) => !!x && typeof x === 'object',
  )
  const base = cached && isConfig(cached.config) ? cached.config : defaultConfig()
  const model = cached && isModel(cached.model) ? cached.model : EMPTY_MODEL
  const pending = readStored<WordPadOp[]>(PENDING_KEY, [], Array.isArray)
  return {
    base,
    config: applyOps(base, pending).config,
    model,
    pending,
    refused: '',
  }
}

let state: WordPadState = initial()
const listeners = new Set<() => void>()

function set(next: Partial<WordPadState>) {
  state = { ...state, ...next }
  listeners.forEach((l) => l())
}

function adopt(base: WordPadConfig, model: WordPadModel, pending: WordPadOp[]) {
  writeStored(CACHE_KEY, { config: base, model, at: Date.now() })
  set({ base, model, pending, config: applyOps(base, pending).config })
}

let fetched = false
let fetching = false
let flushing = false

/**
 * Called when the name field opens. The first call in a session asks the
 * backend; every call sends whatever edits are still queued.
 */
export function ensureWordPad(): void {
  // Switched off (flag.ts): no read and no queued edit goes out from here.
  if (!WORDPAD_ON) return
  if (!fetched && !fetching) {
    readWordList()
    return
  }
  void flushWordPad()
}

/**
 * With the pad switched off (flag.ts): the team's current word list, read
 * once a session for voice and AI name to tidy with. Read only: no queued
 * edit is sent (flushWordPad is gated off too) and nothing is learned. A
 * no-op while the pad is on, where ensureWordPad does the read.
 */
export function refreshWordList(): void {
  if (WORDPAD_ON || fetched || fetching) return
  readWordList()
}

function readWordList(): void {
  fetching = true
  api
    .wordPad()
    .then((r) => {
      fetched = true
      if (!r) return
      const model = isModel(r.model) ? r.model : state.model
      // A read answered after an edit's reply can carry an older config
      // (it was read before the edit saved), and a backend that could not
      // read its property serves the suggested set at version 0. Neither
      // may replace a newer copy this phone already has; the model is
      // still taken.
      if (isConfig(r.config) && Number(r.config.version) >= Number(state.base.version || 0)) {
        adopt(r.config, model, state.pending)
      } else {
        writeStored(CACHE_KEY, { config: state.base, model, at: Date.now() })
        set({ model })
      }
    })
    .catch(() => {
      // Offline or slow: the pad goes on with what it has. Asked again on
      // the next open.
    })
    .finally(() => {
      fetching = false
      // Gated: sends nothing while the pad is switched off.
      void flushWordPad()
    })
}

/** A fresh op id: the backend skips a resend of an op it already handled. */
function opId(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  } catch {
    // Not a secure context: fall through.
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`
}

/**
 * The backend refused the edit itself (a word too long, a malformed op, over
 * the size cap): sending it again would be refused again, so it is dropped.
 * Anything else — TS-WPD-21 (the save failed), TS-WPD-24 (the read failed),
 * offline, a timeout, the lock busy — stays queued and is sent again.
 */
export const REFUSED_CODES: ReadonlySet<string> = new Set(
  ['01', '02', '03', '06', '07', '08', '09', '10', '12', '13', '14', '15', '16', '17', '18', '19', '20'].map(
    (n) => `TS-WPD-${n}`,
  ),
)

/** Codes for one op's own text (empty, too long, a control character): only that op is dropped. */
const TEXT_CODES: ReadonlySet<string> = new Set(['TS-WPD-01', 'TS-WPD-02', 'TS-WPD-03'])

/**
 * What the backend would refuse in this op's own text, in its words
 * (wordPadCheckText_ in WordPad.gs), or '' when it is fine. Checked before an
 * op is queued, and to find the one op a refused batch was refused for.
 */
export function opProblem(op: WordPadOp): string {
  const texts: [unknown, number, string][] = []
  switch (op.op) {
    case 'addWord':
    case 'removeWord':
    case 'moveWord':
      texts.push([op.word, LIMITS.word, 'word'], [op.tab, LIMITS.tabName, 'tab name'])
      break
    case 'renameTab':
      texts.push([op.from, LIMITS.tabName, 'tab name'], [op.to, LIMITS.tabName, 'tab name'])
      break
    case 'addTab':
    case 'removeTab':
    case 'moveTab':
      texts.push([op.name, LIMITS.tabName, 'tab name'])
      break
    default:
      break
  }
  for (const [value, max, what] of texts) {
    const s = String(value ?? '').replace(/\s+/g, ' ').trim()
    if (!s) return `An empty ${what} cannot be saved.`
    if (s.length > max) return `The ${what} "${s.slice(0, 40)}" is longer than ${max} characters.`
    if (/[\u0000-\u001f\u007f]/.test(s)) return `The ${what} contains a control character.`
  }
  return ''
}

/**
 * An edit: shown at once, queued, and sent. An op the backend would refuse
 * for its own text is said and never queued, so it cannot take the rest of
 * the queue down with it.
 */
export function editWordPad(ops: readonly WordPadOp[]): void {
  // Switched off (flag.ts): nothing writes to the team's words.
  if (!WORDPAD_ON) return
  const ok = ops.filter((o) => !opProblem(o))
  const bad = ops.find((o) => opProblem(o))
  const refused = bad ? opProblem(bad) : ''
  if (!ok.length) {
    if (refused) set({ refused })
    return
  }
  const pending = [...state.pending, ...ok.map((o) => (o.id ? o : { ...o, id: opId() }))]
  writeStored(PENDING_KEY, pending)
  set({ pending, config: applyOps(state.config, ok).config, refused })
  void flushWordPad()
}

/** Send the queue, a batch at a time, until it is empty or the send fails. */
export async function flushWordPad(): Promise<void> {
  // Switched off (flag.ts): edits queued before stay on this phone, unsent,
  // until the pad is back.
  if (!WORDPAD_ON) return
  if (flushing || state.pending.length === 0) return
  flushing = true
  let again = false
  try {
    const batch = state.pending.slice(0, LIMITS.ops)
    try {
      const r = await api.wordPadEdit(state.base.version, batch)
      // Edits made while this was in flight stay queued, on top of the answer.
      const rest = state.pending.slice(batch.length)
      writeStored(PENDING_KEY, rest)
      adopt(isConfig(r?.config) ? r.config : state.base, state.model, rest)
      again = rest.length > 0
    } catch (e) {
      // Refused outright by the word pad's own rules (too long, too many):
      // dropped and said. Anything else stays queued (REFUSED_CODES).
      // A refusal for one op's own text (TS-WPD-01 to -03) drops only the
      // ops that would be refused for it, and the rest are sent again; one
      // bad word must not cost the phone its whole queue. (A queue saved
      // before ops were checked on the way in can still hold one.)
      const offenders = batch.filter((o) => opProblem(o))
      if (e instanceof ApiError && typeof e.code === 'string' && TEXT_CODES.has(e.code) && offenders.length > 0) {
        const rest = state.pending.filter((o) => !offenders.includes(o))
        writeStored(PENDING_KEY, rest)
        set({
          pending: rest,
          config: applyOps(state.base, rest).config,
          refused: e.display,
        })
        again = rest.length > 0
      } else if (e instanceof ApiError && typeof e.code === 'string' && REFUSED_CODES.has(e.code)) {
        const rest = state.pending.slice(batch.length)
        writeStored(PENDING_KEY, rest)
        set({
          pending: rest,
          config: applyOps(state.base, rest).config,
          refused: e.display,
        })
        again = rest.length > 0
      }
    }
  } finally {
    flushing = false
  }
  if (again) await flushWordPad()
}

if (typeof window !== 'undefined') {
  window.addEventListener('online', () => void flushWordPad())
}

function subscribe(l: () => void) {
  listeners.add(l)
  return () => listeners.delete(l)
}

export function getWordPadState(): WordPadState {
  return state
}

export function useWordPad(): WordPadState {
  return useSyncExternalStore(subscribe, getWordPadState, getWordPadState)
}

/** For tests: start again from what localStorage holds now. */
export function resetWordPadStore(): void {
  fetched = false
  fetching = false
  flushing = false
  state = initial()
  listeners.forEach((l) => l())
}

/** "Name field opens with": this device only. */
export type OpenWith = 'keyboard' | 'pad'
export function readOpenWith(): OpenWith {
  return readStored<OpenWith>(OPEN_KEY, 'keyboard', (x) => x === 'keyboard' || x === 'pad')
}
export function writeOpenWith(v: OpenWith): void {
  writeStored(OPEN_KEY, v)
}

/** Words this phone used lately, for completing a half-typed word. */
export function readRecent(): string[] {
  return readStored<string[]>(RECENT_KEY, [], (x) => Array.isArray(x) && x.every((w) => typeof w === 'string'))
}
export function rememberWord(w: string): string[] {
  const next = [w, ...readRecent().filter((x) => x.toLowerCase() !== w.toLowerCase())].slice(0, 12)
  writeStored(RECENT_KEY, next)
  return next
}
