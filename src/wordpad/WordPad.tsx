import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal, flushSync } from 'react-dom'
import Icon from '../ui/Icon'
import { VALUE_NAME_PROVEN } from '../lib/tiktok-rules'

/**
 * The word pad (off by flag) warns and counts against the shop's stated name
 * length (`nameMax`, from listingState: 80 tried, 50 once refused, 50 when
 * unknown), the same figure as the form's preview and the backend's clip
 * (review, 6 Dec). Its shortening help (snap.ts) still aims at the 50 TikTok
 * has always taken.
 */
import {
  chipInsert,
  completions,
  contextTokens,
  emptyPad,
  isNum,
  learnCandidate,
  padBack,
  padBrackets,
  padDigit,
  padSpace,
  padText,
  padUnit,
  padWord,
  predict,
  sameAs,
  tabOf,
  tokensOf,
  wordForms,
  isCounted,
  type PadState,
  type WordPadConfig,
} from './logic'
import { shortenStep } from './snap'
import {
  editWordPad,
  ensureWordPad,
  readOpenWith,
  readRecent,
  rememberWord,
  useWordPad,
  writeOpenWith,
  type OpenWith,
} from './store'
import Customise from './Customise'

/**
 * The Studio variant-name field, with the word pad (Brien approved, 5 Dec).
 *
 * The keyboard is the default and stays exactly as it was: the field is an
 * ordinary input whose value IS the form's variant state. Under it, one slim
 * row: a "Word pad" switch and up to three next-word suggestions (five on an
 * iPad), learned from this listing's own names first and the team's after.
 *
 * The word pad, one tap away, builds the same name from the team's words.
 * The rules that make it work on an iPhone come from the research notes and
 * each is load-bearing:
 *
 *   - In pad mode the real input is NEVER focused. The name shows as tokens
 *     with a drawn caret, so no system keyboard can appear.
 *   - Back to the keyboard happens in a click handler, with ONE synchronous
 *     focus(): iOS only raises its keyboard for a focus made inside a tap.
 *   - Pad keys and suggestion chips cancel pointerdown/mousedown, so tapping
 *     one neither moves focus nor drops the iOS keyboard.
 *   - The pad is placed from visualViewport, not the layout viewport, and the
 *     page is padded by its height so the field can sit above it.
 */

export interface EarlierName {
  identifier: string
  /** The name without its identifier. */
  name: string
}

/** Width, kept current: 3 or 5 suggestions, and the split pad from 1000 px. */
function useViewportWidth(): number {
  const [w, setW] = useState(() => (typeof window === 'undefined' ? 390 : window.innerWidth))
  useEffect(() => {
    const on = () => setW(window.innerWidth)
    window.addEventListener('resize', on)
    return () => window.removeEventListener('resize', on)
  }, [])
  return w
}

/** Words asked about once per session ("Add “kori” to the word pad?"). */
const asked = new Set<string>()

interface ToastState {
  message: string
  undo?: () => void
  /** Offer to add a word to a tab. */
  learn?: string
}

const prevent = (e: { preventDefault: () => void }) => e.preventDefault()

/**
 * A short tick under the finger on a pad key (Android). iOS Safari has no
 * vibrate at all, so there it is a no-op; a browser that throws is ignored.
 */
export function haptic(): void {
  try {
    const n = typeof navigator === 'undefined' ? null : (navigator as Navigator & { vibrate?: (p: number) => boolean })
    if (n && typeof n.vibrate === 'function') n.vibrate(8)
  } catch {
    // Not allowed here: no tick.
  }
}

/**
 * Two taps on the same word key within this long are one tap that bounced:
 * the word is added once. A word wanted twice is tapped again after a beat.
 */
export const DOUBLE_TAP_MS = 350

/** How long a press must last to open the word menu, and how far it may drift. */
export const LONG_PRESS_MS = 450
const LONG_PRESS_SLOP = 10

/**
 * Long-press for many buttons with one timer: `bind(fire)` gives a button
 * its pointer handlers; `fire` returns whether it opened something, and if it
 * did, the click that follows the press is swallowed (`consumed`). Moving
 * more than a few pixels — a scroll of the pad — cancels it.
 */
function useLongPress() {
  const press = useRef<{ timer: number; x: number; y: number } | null>(null)
  const fired = useRef(false)
  const cancel = () => {
    if (press.current) window.clearTimeout(press.current.timer)
    press.current = null
  }
  useEffect(() => cancel, [])
  const bind = (fire: (el: HTMLElement) => boolean) => ({
    onPointerDown: (e: React.PointerEvent<HTMLElement>) => {
      cancel()
      fired.current = false
      const el = e.currentTarget
      press.current = {
        x: e.clientX,
        y: e.clientY,
        timer: window.setTimeout(() => {
          press.current = null
          fired.current = fire(el)
        }, LONG_PRESS_MS),
      }
    },
    onPointerMove: (e: React.PointerEvent<HTMLElement>) => {
      const p = press.current
      if (p && Math.hypot(e.clientX - p.x, e.clientY - p.y) > LONG_PRESS_SLOP) cancel()
    },
    onPointerUp: cancel,
    onPointerCancel: cancel,
    onPointerLeave: cancel,
    // The keyboard's way in: the context-menu key, or Shift+F10.
    onKeyDown: (e: React.KeyboardEvent<HTMLElement>) => {
      if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
        e.preventDefault()
        cancel()
        fire(e.currentTarget)
        fired.current = false
      }
    },
    // Android opens its own menu on a long press; this one replaces it.
    onContextMenu: (e: React.MouseEvent) => e.preventDefault(),
  })
  const consumed = () => {
    const f = fired.current
    fired.current = false
    return f
  }
  /** The menu closed: a press that opened it but brought no click (Android) must not swallow the next one. */
  const reset = () => {
    fired.current = false
  }
  return { bind, consumed, reset }
}

/** The word menu: which word, where it was pressed, and what it would change. */
interface WordMenuState {
  word: string
  forms: { label: string; value: string }[]
  /** What opened it, for focus to go back to. */
  from: HTMLElement
  rect: { left: number; top: number; bottom: number; width: number }
  /** A pad key adds the form; a token in the name is replaced by it. */
  target: { kind: 'key' } | { kind: 'tok'; index: number }
}

/** The nearest ancestor that scrolls vertically, else null for the page. */
function scrollParent(el: HTMLElement | null): HTMLElement | null {
  for (let n = el?.parentElement ?? null; n && n !== document.body; n = n.parentElement) {
    const oy = getComputedStyle(n).overflowY
    if ((oy === 'auto' || oy === 'scroll') && n.scrollHeight > n.clientHeight + 1) return n
  }
  return null
}

export default function WordPadField({
  identifier,
  value,
  onChange,
  earlier,
  inputClassName,
  labelClassName,
  label = 'Variant name',
  checkDuplicate = true,
  nameMax = VALUE_NAME_PROVEN,
}: {
  identifier: string
  value: string
  onChange: (value: string) => void
  /** This listing's variations, oldest first, identifiers stripped. */
  earlier: readonly EarlierName[]
  inputClassName: string
  labelClassName: string
  /** The field's label (and its input's name). */
  label?: string
  /**
   * Warn when the name equals an earlier one. Off for Bulk Add's shared name,
   * which every photo's design and identifier already make unique.
   */
  checkDuplicate?: boolean
  /** The shop's value-name length, as the form counts it. */
  nameMax?: number
}) {
  const { config, model } = useWordPad()
  const [mode, setMode] = useState<OpenWith>(readOpenWith)
  const [pad, setPad] = useState<PadState>(() => emptyPad())
  const [padOpen, setPadOpen] = useState(false)
  const [cat, setCat] = useState(0)
  const [jumped, setJumped] = useState<number | null>(null)
  const [sheet, setSheet] = useState<{
    section: number
    focusAdd: boolean
  } | null>(null)
  const [toast, setToast] = useState<ToastState | null>(null)
  const [said, setSaid] = useState('')
  const [recent, setRecent] = useState<string[]>(readRecent)
  const width = useViewportWidth()
  const wide = width >= 1000
  const chipsMax = width >= 700 ? 5 : 3
  const inputRef = useRef<HTMLInputElement>(null)
  const areaRef = useRef<HTMLDivElement>(null)
  const padRef = useRef<HTMLElement>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  const rowRef = useRef<HTMLDivElement>(null)
  const switching = useRef(false)
  /** The token Same as highlighted (a hint, not the operator's pick): ⌫ still takes the last word. */
  const hinted = useRef(-1)
  const [menu, setMenu] = useState<WordMenuState | null>(null)
  /** A short viewport (a phone on its side): the pad goes compact. */
  const [short, setShort] = useState(false)
  const longPress = useLongPress()

  /** Open the word menu for a word, if it has another form to offer. */
  function openMenu(word: string, el: HTMLElement, target: WordMenuState['target']): boolean {
    const forms = wordForms(word, { number: isCounted(config, word) })
    if (forms.length === 0) return false
    const r = el.getBoundingClientRect()
    haptic()
    setMenu({ word, forms, from: el, rect: { left: r.left, top: r.top, bottom: r.bottom, width: r.width }, target })
    return true
  }

  function closeMenu() {
    longPress.reset()
    setMenu(null)
  }

  function applyForm(m: WordMenuState, form: string) {
    closeMenu()
    if (m.target.kind === 'key') {
      addWord(form)
      return
    }
    const i = m.target.index
    if (i < 0 || i >= pad.toks.length) return
    const toks = pad.toks.slice()
    toks[i] = form
    update({ toks, sel: -1, building: false, spaced: false }, `Changed to ${form}`)
  }

  useEffect(() => ensureWordPad(), [])

  // The form's state is the truth. A name that arrives from elsewhere while
  // the pad is in use (voice, AI name, the form clearing after List) becomes
  // the pad's tokens.
  const padValue = padText(pad)
  useEffect(() => {
    if (mode === 'pad' && value !== padValue) setPad(emptyPad(tokensOf(value, config)))
    // Only when the value changes: the pad's own edits already match it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, mode])

  const earlierNames = useMemo(() => earlier.map((e) => e.name), [earlier])
  const same = useMemo(() => sameAs(earlier, config), [earlier, config])
  const name = value.replace(/\s+/g, ' ').trim()
  const dup = name && checkDuplicate
    ? earlier.find((e) => e.name.replace(/\s+/g, ' ').trim().toLowerCase() === name.toLowerCase())
    : undefined
  const tooLong = name.length > 0 && `${identifier} ${name}`.length > nameMax

  const say = (s: string, text = value) => setSaid(`${s}. Name: ${text || 'empty'}`)

  const showToast = useCallback((t: ToastState | null) => setToast(t), [])
  useEffect(() => {
    if (!toast) return
    const id = window.setTimeout(() => setToast(null), toast.learn || toast.undo ? 9000 : 4500)
    return () => window.clearTimeout(id)
  }, [toast])

  // ---- learning: a word typed that the pad does not know ----
  const learn = useCallback(
    (text: string) => {
      const w = learnCandidate(text, config, asked)
      if (!w) return
      asked.add(w.toLowerCase())
      showToast({ message: `Add “${w}” to the word pad?`, learn: w })
    },
    [config, showToast],
  )

  // ---- the pad's own edits ----
  function update(next: PadState, announce?: string) {
    if (next.sel !== hinted.current) hinted.current = -1
    setPad(next)
    const text = padText(next)
    if (text !== value) onChange(text)
    if (announce) say(announce, text)
  }

  function go(i: number, auto = false) {
    setCat(i)
    setJumped(auto ? i : null)
    if (bodyRef.current) bodyRef.current.scrollTop = 0
  }

  const predictFor = (toks: string[], n: number) => predict(toks, { config, model, earlier: earlierNames, n })

  function autoJump(next: PadState) {
    if (!config.jump || pad.sel >= 0) return
    const nx = predictFor(next.toks, 1)[0]
    if (!nx) return
    const ti = tabOf(config, nx)
    if (ti >= 0 && ti + 1 !== cat) go(ti + 1, true)
  }

  /** The last word added and when: a second tap on it within a moment is a bounce. */
  const lastAdd = useRef<{ w: string; at: number; n: number } | null>(null)
  function addWord(w: string) {
    const now = Date.now()
    const l = lastAdd.current
    if (l && l.w === w && now - l.at < DOUBLE_TAP_MS && pad.toks.length === l.n) {
      lastAdd.current = { ...l, at: now }
      return
    }
    const next = padWord(pad, w)
    lastAdd.current = { w, at: now, n: next.toks.length }
    update(next, `Added ${w}`)
    setRecent(rememberWord(w))
    autoJump(next)
  }

  function unit(u: string) {
    if (u === '( )') {
      const next = padBrackets(pad)
      if (next === pad) {
        say('Type a size first, then (…)')
        return
      }
      update(next, 'Brackets')
      if (config.jump && !wide) go(1, true)
      return
    }
    update(padUnit(pad, u), `Added ${u}`)
  }

  // ---- switching (keyboard is the default) ----
  /**
   * MUST run inside a click (or a key press): iOS only opens its keyboard for
   * a focus made in a real user gesture. `selIndex` is the pad token to
   * select, found by its place in the name — not by searching for its text,
   * which picked "tea" inside "teaspoon" or a later repeat of the word.
   */
  function toKeyboard(selIndex?: number) {
    const toks = mode === 'pad' ? pad.toks : []
    const sel = selIndex !== undefined && selIndex >= 0 && selIndex < toks.length ? selIndex : -1
    let text = mode === 'pad' ? padText(pad) : value
    // Typing goes on at the end: a space after the last word, so the next
    // word typed is not glued to it ("Seat cushion" + "blue"). The form
    // trims it on save.
    if (sel < 0 && text.trim() && !/\s$/.test(text)) text += ' '
    flushSync(() => {
      setMode('keyboard')
      setPadOpen(false)
      if (text !== value) onChange(text)
    })
    const el = inputRef.current
    if (el) {
      el.setAttribute('inputmode', 'text')
      el.focus()
      const at = sel >= 0 ? toks.slice(0, sel).join(' ').length + (sel ? 1 : 0) : -1
      try {
        if (sel >= 0) el.setSelectionRange(at, at + toks[sel]!.length)
        else el.setSelectionRange(text.length, text.length)
      } catch {
        // Not every input type allows a selection; text does.
      }
    }
    writeOpenWith('keyboard')
  }

  /** The word pad never focuses the real input, so no system keyboard can appear. */
  function toPad() {
    switching.current = true
    inputRef.current?.blur()
    switching.current = false
    const toks = tokensOf(value, config)
    setPad(emptyPad(toks))
    const text = toks.join(' ')
    if (text !== value) onChange(text)
    setMode('pad')
    if (!wide && cat === 0 && toks.length) setCat(1)
    setPadOpen(true)
    writeOpenWith('pad')
  }

  // ---- chips ----
  function insertChip(w: string, completing: boolean) {
    if (mode === 'pad') return addWord(w)
    const el = inputRef.current
    if (!el) return
    const focused = document.activeElement === el
    const v = el.value
    const s = focused ? (el.selectionStart ?? v.length) : v.length
    const e = focused ? (el.selectionEnd ?? s) : v.length
    const ins = chipInsert(v, s, e, w, completing)
    el.setRangeText(ins.text, ins.start, ins.end, 'end')
    if (!focused) el.focus()
    // setRangeText changes the value behind React's back: its value tracker
    // still holds the old text, so an edit that later returned the field to
    // that text (select all, delete) would fire no onChange and the form
    // would keep the chip's text. An input event lets React see the change
    // and update its tracker; the direct call after it is a no-op when React
    // already took it (and covers a DOM whose setRangeText React saw).
    el.dispatchEvent(new Event('input', { bubbles: true }))
    onChange(el.value)
    setRecent(rememberWord(w))
    say(`Added ${w}`, el.value)
  }

  function applySame() {
    if (!same) return
    if (mode === 'pad') {
      hinted.current = same.diff
      update(
        {
          toks: same.words.slice(),
          sel: same.diff,
          building: false,
          spaced: false,
        },
        `Copied ${same.identifier}`,
      )
      setPadOpen(true)
      const ti = tabOf(config, same.words[same.diff]!)
      if (ti >= 0) go(ti + 1)
      showToast({
        message: `Copied ${same.identifier}. Tap a word to swap the highlighted one; ⌫ deletes the last word.`,
      })
      return
    }
    const el = inputRef.current
    if (!el) return
    el.value = same.name
    el.focus()
    try {
      el.setSelectionRange(same.start, same.end)
    } catch {
      /* a text input always allows it */
    }
    onChange(same.name)
    say(`Copied ${same.identifier}`, same.name)
    showToast({
      message: `Copied ${same.identifier} — the selected word is the one that changed last time. Type to replace it.`,
    })
  }

  // ---- placing the pad ----
  useEffect(() => {
    if (!padOpen) return
    const root = document.documentElement
    root.classList.add('wp-open')
    const place = () => {
      const el = padRef.current
      if (!el) return
      const vv = window.visualViewport
      const layoutH = root.clientHeight || window.innerHeight
      const vvH = vv ? vv.height : layoutH
      const vvTop = vv ? vv.offsetTop : 0
      // Pinch-zoomed: do not chase the viewport around.
      if (vv && vv.scale > 1.05) {
        el.style.transform = ''
        return
      }
      // Never taller than the viewport less room for the name above it: a
      // phone on its side in Safari has about 340 px, and a 360 px pad would
      // cover the field it is filling.
      const room = Math.max(200, vvH - 130)
      // A phone on its side (393 px tall, 343 under Safari's bars) cannot fit
      // a 200 px pad under the header, the name and its row: the pad goes
      // compact there and leaves about 150 px above it. Shorten is in its
      // strip too, so the one fix a too-long name needs is always in reach.
      const isShort = vvH < 500
      setShort(isShort)
      const ph = isShort
        ? Math.round(Math.max(170, Math.min(vvH - 150, vvH * 0.6)))
        : Math.round(Math.min(room, Math.max(wide ? 300 : 360, Math.min(wide ? 340 : 400, vvH * 0.52))))
      root.style.setProperty('--wp-pad-h', `${ph}px`)
      const d = vvTop + vvH - layoutH
      el.style.transform = Math.abs(d) > 1 ? `translate3d(0,${d}px,0)` : ''
    }
    const keep = () => {
      const el = padRef.current
      const area = areaRef.current
      if (!el || !area) return
      const vv = window.visualViewport
      const vvTop = vv ? vv.offsetTop : 0
      const vvBottom = vv ? vv.offsetTop + vv.height : window.innerHeight
      const limit = Math.min(el.getBoundingClientRect().top, vvBottom)
      // When the whole area (name, row, warnings) cannot fit above the pad,
      // the name and its row stay in view; on a phone on its side, the name
      // alone (Shorten and Keys are in the pad there).
      const whole = area.getBoundingClientRect()
      const room = limit - (vvTop + 52)
      const row = rowRef.current?.getBoundingClientRect()
      const name = area.firstElementChild?.getBoundingClientRect()
      const r =
        whole.height + 8 <= room || !row || !name
          ? whole
          : row.bottom - whole.top + 8 <= room
            ? { top: whole.top, bottom: row.bottom }
            : { top: whole.top, bottom: name.bottom }
      let dy = 0
      if (r.bottom + 8 > limit) dy = r.bottom + 8 - limit
      else if (r.top < vvTop + 52) dy = r.top - vvTop - 52
      if (Math.abs(dy) <= 1) return
      const sp = scrollParent(area)
      if (sp) sp.scrollTop += dy
      else window.scrollBy(0, dy)
    }
    const both = () => {
      place()
      keep()
    }
    both()
    let raf = requestAnimationFrame(() => (raf = requestAnimationFrame(both)))
    const t1 = window.setTimeout(both, 300)
    const t2 = window.setTimeout(both, 650)
    let pending = 0
    const onVV = () => {
      if (pending) return
      pending = requestAnimationFrame(() => {
        pending = 0
        both()
      })
    }
    const vv = window.visualViewport
    vv?.addEventListener('resize', onVV)
    vv?.addEventListener('scroll', onVV)
    window.addEventListener('resize', onVV)
    return () => {
      cancelAnimationFrame(raf)
      cancelAnimationFrame(pending)
      window.clearTimeout(t1)
      window.clearTimeout(t2)
      vv?.removeEventListener('resize', onVV)
      vv?.removeEventListener('scroll', onVV)
      window.removeEventListener('resize', onVV)
      root.classList.remove('wp-open')
      root.style.removeProperty('--wp-pad-h')
    }
  }, [padOpen, wide])

  // Keyboard mode: iOS scrolls only far enough to show the focused input, and
  // in the Studio form the field sits below the photo, so the row of
  // suggestions under it can land behind the keyboard. On focus, and as the
  // keyboard settles (visualViewport resize), the row is scrolled up above
  // the keyboard — never so far that the field itself leaves the top.
  useEffect(() => {
    if (mode !== 'keyboard') return
    const el = inputRef.current
    if (!el) return
    const timers: number[] = []
    const lift = () => {
      const row = rowRef.current
      if (!row || document.activeElement !== el) return
      const vv = window.visualViewport
      if (vv && vv.scale > 1.05) return
      const vvTop = vv ? vv.offsetTop : 0
      const vvBottom = vv ? vv.offsetTop + vv.height : window.innerHeight
      const r = row.getBoundingClientRect()
      const f = el.getBoundingClientRect()
      const dy = Math.min(r.bottom + 8 - vvBottom, f.top - vvTop - 8)
      if (dy <= 1) return
      const sp = scrollParent(row)
      if (sp) sp.scrollTop += dy
      else window.scrollBy(0, dy)
    }
    const onFocus = () => {
      lift()
      timers.push(window.setTimeout(lift, 300), window.setTimeout(lift, 650))
    }
    const vv = window.visualViewport
    el.addEventListener('focus', onFocus)
    vv?.addEventListener('resize', lift)
    return () => {
      el.removeEventListener('focus', onFocus)
      vv?.removeEventListener('resize', lift)
      timers.forEach((t) => window.clearTimeout(t))
    }
  }, [mode])

  // Pad mode with a hardware keyboard (an iPad on a stand): the real input is
  // not focused, so a key press would go nowhere. The first printable key or
  // Backspace switches to the keyboard — a key press is a user gesture, so
  // the focus is allowed — and the key then lands in the field.
  const toKeyboardRef = useRef<() => void>(() => {})
  toKeyboardRef.current = () => toKeyboard()
  useEffect(() => {
    if (mode !== 'pad' || sheet) return
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return
      if (!(e.key.length === 1 || e.key === 'Backspace')) return
      const t = e.target as HTMLElement | null
      if (t && t.closest?.('input, textarea, select, [contenteditable=""], [contenteditable="true"]')) return
      // Space on a focused button presses it; leave that alone.
      if (e.key === ' ' && t?.closest?.('button')) return
      toKeyboardRef.current()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [mode, sheet])

  // A tap anywhere but the pad, the name or the row under it puts the pad
  // away, like a keyboard. The sheet and the toast are part of it.
  const closeRef = useRef<() => void>(() => {})
  closeRef.current = () => {
    setPadOpen(false)
    setPad((p) => (p.sel >= 0 ? { ...p, sel: -1 } : p))
    learn(padText(pad))
  }
  useEffect(() => {
    if (!padOpen) return
    let later: (() => void) | null = null
    const down = (e: Event) => {
      const t = e.target as Element | null
      if (!t || !t.closest) return
      if (t.closest('[data-wp-keep]')) {
        if (t.closest('[data-wp-press]')) e.preventDefault()
        return
      }
      // A tap on a control (AI name, Voice, a field): the pad goes after its
      // click, not before. Closing first moves the page under the finger (on
      // a landscape iPad the form column shrinks back) and the click lands on
      // whatever is there now, or on nothing.
      if (t.closest('button, a, input, select, textarea, label, [role="button"]')) {
        if (later) return
        let timer = 0
        const go = () => {
          window.clearTimeout(timer)
          document.removeEventListener('click', go)
          later = null
          closeRef.current()
        }
        later = go
        document.addEventListener('click', go)
        // A press that becomes a scroll brings no click.
        timer = window.setTimeout(go, 700)
        return
      }
      closeRef.current()
    }
    const mouse = (e: Event) => {
      const t = e.target as Element | null
      if (t?.closest?.('[data-wp-press]')) e.preventDefault()
    }
    document.addEventListener('pointerdown', down, true)
    document.addEventListener('mousedown', mouse, true)
    return () => {
      document.removeEventListener('pointerdown', down, true)
      document.removeEventListener('mousedown', mouse, true)
      if (later) document.removeEventListener('click', later)
    }
  }, [padOpen])

  // ---- what the row under the field offers ----
  const comp = mode === 'keyboard' ? completions(value, { config, recent, n: chipsMax }) : null
  // With the pad put away (after List, say) the row offers it too: the pad's
  // own strip is not on screen to.
  const showSame = (mode === 'keyboard' || !padOpen) && !value.trim() && !!same
  const chips =
    mode === 'keyboard' ? (comp ?? predictFor(contextTokens(value, config), chipsMax - (showSame ? 1 : 0))) : []

  const tokenTap = (i: number) => {
    hinted.current = -1
    if (!padOpen) setPadOpen(true)
    const sel = pad.sel === i ? -1 : i
    setPad({ ...pad, sel, building: false, spaced: false })
    if (sel >= 0) {
      const tok = pad.toks[sel]!
      const ti = tabOf(config, tok)
      if (ti >= 0) go(ti + 1)
      else if (isNum(tok) && !wide) go(0)
      say(`Selected ${tok}`)
    }
  }

  const counted = `${identifier} ${name}`.trim().length

  // Over TikTok's limit: one chip that shortens the house way — "w/" for
  // "with", "&" for "and", cm, pcs — and, once those are used, offers the
  // least telling word to drop.
  const shorten = tooLong ? shortenStep(name, config) : null
  function applyShorten() {
    if (!shorten) return
    const text = shorten.text
    if (mode === 'pad') update(emptyPad(tokensOf(text, config)), shorten.kind === 'drop' ? `Dropped ${shorten.word}` : 'Shortened')
    else {
      onChange(text)
      say(shorten.kind === 'drop' ? `Dropped ${shorten.word}` : 'Shortened', text)
    }
  }

  return (
    <>
      <div ref={areaRef} className="space-y-2" style={{ scrollMarginBottom: 'calc(var(--wp-pad-h, 360px) + 16px)' }}>
        <label className={labelClassName}>
          {label}
          <input
            ref={inputRef}
            value={value}
            onChange={(e) => onChange(e.target.value)}
            onBlur={() => {
              if (!switching.current && mode === 'keyboard') learn(value)
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                e.currentTarget.blur()
              }
            }}
            hidden={mode === 'pad'}
            inputMode="text"
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            placeholder="Say it, or type it"
            aria-label={label}
            className={inputClassName}
          />
          {mode === 'pad' && (
            <div
              data-wp-keep=""
              data-wp-press=""
              role="group"
              aria-label="Variant name, built with the word pad"
              className={`w-full min-w-0 min-h-13 bg-sunken border rounded-[16px] px-2 py-1 flex flex-wrap items-center gap-1 cursor-text ${padOpen ? 'border-accent' : 'border-line'}`}
              onClick={(e) => {
                // The empty part of the field: open the pad, nothing selected.
                if ((e.target as Element).closest('button')) return
                e.preventDefault()
                setPadOpen(true)
                if (pad.sel >= 0) setPad({ ...pad, sel: -1 })
              }}
            >
              {pad.toks.length === 0 ? (
                <button type="button" className="wp-tok text-muted" onClick={() => setPadOpen(true)}>
                  Tap words below
                </button>
              ) : (
                pad.toks.map((t, i) => (
                  <button
                    key={`${i}-${t}`}
                    type="button"
                    className="wp-tok"
                    aria-pressed={pad.sel === i}
                    aria-label={`${t}, word ${i + 1} of ${pad.toks.length}. Tap to swap it; hold, or Shift+F10, for plural and case.`}
                    {...longPress.bind((el) => openMenu(t, el, { kind: 'tok', index: i }))}
                    onClick={() => {
                      if (longPress.consumed()) return
                      tokenTap(i)
                    }}
                  >
                    {t}
                  </button>
                ))
              )}
              {padOpen && pad.sel < 0 && <span aria-hidden="true" className={`wp-caret${pad.spaced ? ' ml-2' : ''}`} />}
            </div>
          )}
        </label>

        {/* One slim row: the switch, then the suggestions. */}
        <div
          ref={rowRef}
          data-wp-keep=""
          data-wp-press=""
          className="flex items-center gap-1.5 min-w-0"
          onPointerDown={prevent}
          onMouseDown={prevent}
        >
          <button
            type="button"
            onClick={() => (mode === 'pad' ? toKeyboard(pad.sel >= 0 ? pad.sel : undefined) : toPad())}
            aria-label={mode === 'pad' ? 'Switch to keyboard' : 'Switch to word pad'}
            className="shrink-0 min-h-11 min-w-24 px-3 inline-flex items-center justify-center gap-1.5 rounded-[12px] border-[1.5px] border-line3 bg-transparent text-sm font-semibold text-fg2"
          >
            <Icon name={mode === 'pad' ? 'keyboard' : 'grid'} size={18} />
            {mode === 'pad' ? 'Keyboard' : 'Word pad'}
          </button>
          {/* On a phone on its side the pad covers this row: Shorten is in the pad's strip there. */}
          {shorten && !(short && padOpen && mode === 'pad') && (
            <button
              type="button"
              onClick={applyShorten}
              aria-label={shorten.kind === 'drop' ? `Shorten: drop ${shorten.word}` : 'Shorten the name'}
              className="shrink-0 min-w-11 min-h-11 px-3 rounded-[12px] border border-warn-line bg-warn-tint text-[15px] font-semibold text-warn truncate"
            >
              {shorten.kind === 'drop' ? `Drop “${shorten.word}”` : 'Shorten'}
            </button>
          )}
          {showSame && same && (
            <button
              type="button"
              onClick={applySame}
              aria-label={`Start from ${same.identifier}: ${same.name}`}
              className="min-w-11 min-h-11 px-3 rounded-[12px] border border-dashed border-line3 text-[15px] text-fg2 truncate shrink"
            >
              ↻ Same as {same.identifier}
            </button>
          )}
          {chips.map((w, i) => (
            <button
              key={w}
              type="button"
              onClick={() => insertChip(w, comp !== null)}
              aria-label={`Add ${w}`}
              className={`min-w-11 min-h-11 px-3 rounded-[12px] border text-[15px] text-fg truncate shrink ${
                i === 0 && !showSame ? 'border-accent' : 'border-line'
              }`}
            >
              {w}
            </button>
          ))}
          {mode === 'pad' && (
            <span
              className={`ml-auto shrink-0 text-xs ${counted > nameMax ? 'text-bad font-semibold' : 'text-ghost'}`}
            >
              {counted}/{nameMax}
            </span>
          )}
        </div>

        {dup && (
          <p className="text-xs text-warn">
            Same name as {dup.identifier} — change a word so buyers can tell them apart.
          </p>
        )}
        {tooLong && (
          <p className="text-xs text-warn">
            Too long for TikTok: buyers see the first {nameMax} characters. Try “w/” for “with”, or drop a word.
          </p>
        )}
        <p className="sr-only" aria-live="polite">
          {said}
        </p>
      </div>

      {mode === 'pad' &&
        padOpen &&
        createPortal(
          <Pad
            padRef={padRef}
            bodyRef={bodyRef}
            config={config}
            wide={wide}
            cols={width >= 700 ? 5 : 3}
            cat={cat}
            jumped={jumped}
            strip={(() => {
              if (pad.sel >= 0) {
                const tok = pad.toks[pad.sel]!.toLowerCase()
                const t = config.tabs.find((x) => x.w.some((w) => w.toLowerCase() === tok))
                return {
                  same: null,
                  words: t ? t.w.filter((w) => w.toLowerCase() !== tok).slice(0, 12) : predictFor(pad.toks, 8),
                  best: false,
                }
              }
              if (!pad.toks.length) return { same, words: predictFor([], 6), best: true }
              return { same: null, words: predictFor(pad.toks, 8), best: true }
            })()}
            onTab={(i) => go(i)}
            onEdit={() =>
              setSheet({
                section: wide ? Math.max(cat, 1) : cat || 1,
                focusAdd: false,
              })
            }
            onAddTo={(i) => setSheet({ section: i, focusAdd: true })}
            onSame={applySame}
            onDigit={(d) => update(padDigit(pad, d), d)}
            onUnit={unit}
            onWord={addWord}
            wordKeyProps={(w) => longPress.bind((el) => openMenu(w, el, { kind: 'key' }))}
            pressed={longPress.consumed}
            onSpace={() => {
              update(padSpace(pad))
              say('Space')
            }}
            onBack={() => {
              // Same as's highlight is only a hint: ⌫ deletes the last word.
              const from = pad.sel >= 0 && pad.sel === hinted.current ? { ...pad, sel: -1 } : pad
              hinted.current = -1
              update(padBack(from), 'Deleted')
            }}
            onDone={() => {
              setPadOpen(false)
              setPad((p) => ({ ...p, sel: -1 }))
              learn(padText(pad))
            }}
            onKeys={() => toKeyboard(pad.sel >= 0 ? pad.sel : undefined)}
            short={short}
            shorten={
              shorten
                ? {
                    label: shorten.kind === 'drop' ? `Drop “${shorten.word}”` : 'Shorten',
                    aria: shorten.kind === 'drop' ? `Shorten: drop ${shorten.word}` : 'Shorten the name',
                    count: `${counted}/${nameMax}`,
                  }
                : null
            }
            onShorten={applyShorten}
          />,
          document.body,
        )}

      {menu &&
        createPortal(
          <WordMenu menu={menu} onPick={(form) => applyForm(menu, form)} onClose={closeMenu} />,
          document.body,
        )}

      {sheet &&
        createPortal(
          <Customise
            config={config}
            section={sheet.section}
            focusAdd={sheet.focusAdd}
            onSection={(section) => setSheet({ section, focusAdd: false })}
            onToast={(message, undo) => showToast({ message, undo })}
            onClose={() => {
              setSheet(null)
              setCat((c) => (c > config.tabs.length ? 0 : c))
            }}
          />,
          document.body,
        )}

      {toast &&
        createPortal(
          <Toast
            toast={toast}
            config={config}
            padOpen={padOpen && mode === 'pad'}
            onClose={() => setToast(null)}
            onAdd={(word, tab) => {
              editWordPad([{ op: 'addWord', tab, word }])
              setToast({ message: `Added “${word}” for the whole team` })
            }}
          />,
          document.body,
        )}
    </>
  )
}

/** The pad itself: strip, keys, tabs, and the bottom row. */
function Pad({
  padRef,
  bodyRef,
  config,
  wide,
  cols,
  cat: catIn,
  jumped,
  strip,
  onTab,
  onEdit,
  onAddTo,
  onSame,
  onDigit,
  onUnit,
  onWord,
  wordKeyProps,
  pressed,
  onSpace,
  onBack,
  onDone,
  onKeys,
  short = false,
  shorten = null,
  onShorten = () => {},
}: {
  padRef: React.RefObject<HTMLElement | null>
  bodyRef: React.RefObject<HTMLDivElement | null>
  config: WordPadConfig
  wide: boolean
  cols: number
  cat: number
  jumped: number | null
  strip: { same: ReturnType<typeof sameAs>; words: string[]; best: boolean }
  onTab: (i: number) => void
  onEdit: () => void
  onAddTo: (i: number) => void
  onSame: () => void
  onDigit: (d: string) => void
  onUnit: (u: string) => void
  onWord: (w: string) => void
  /** Long-press handlers for a word key (the word menu). */
  wordKeyProps: (w: string) => Record<string, unknown>
  /** True once after a long press: its click is not a tap. */
  pressed: () => boolean
  onSpace: () => void
  onBack: () => void
  onDone: () => void
  onKeys: () => void
  /** A short viewport: compact rows. */
  short?: boolean
  /** The name is over the limit: the Shorten chip, first in the strip. */
  shorten?: { label: string; aria: string; count: string } | null
  onShorten?: () => void
}) {
  // No 123 tab on a wide iPad: the numbers are always beside the words.
  const cat = wide && catIn === 0 ? 1 : Math.min(catIn, config.tabs.length)
  const tab = (i: number, label: string): ReactNode => (
    <button
      key={i}
      type="button"
      role="tab"
      aria-selected={cat === i}
      className={`wp-cat${jumped === i ? ' wp-jump' : ''}`}
      onClick={() => onTab(i)}
    >
      {label}
    </button>
  )
  const numPane = (
    <div className="wp-num">
      <div className="wp-grid wp-digits" style={{ ['--wp-cols' as string]: 3 }}>
        {['1', '2', '3', '4', '5', '6', '7', '8', '9', '.', '0', '00'].map((d) => (
          <button key={d} type="button" className="wp-key" onClick={() => onDigit(d)}>
            {d}
          </button>
        ))}
      </div>
      <div className="wp-grid" style={{ ['--wp-cols' as string]: 3 }}>
        {config.units.slice(0, 9).map((u, i) => (
          <button
            key={`${i}-${u}`}
            type="button"
            className="wp-key wp-unit"
            aria-label={u === '( )' ? 'Brackets' : undefined}
            onClick={() => onUnit(u)}
          >
            {u === '( )' ? '(…)' : u}
          </button>
        ))}
      </div>
    </div>
  )
  const wordGrid = (i: number, c: number) => {
    const t = config.tabs[i - 1]
    if (!t) return null
    return (
      <div className="wp-grid" style={{ ['--wp-cols' as string]: c }}>
        {t.w.map((w) => (
          <button
            key={w}
            type="button"
            className="wp-key"
            {...wordKeyProps(w)}
            onClick={() => {
              if (pressed()) return
              onWord(w)
            }}
          >
            {w}
          </button>
        ))}
        <button type="button" className="wp-key wp-add" onClick={() => onAddTo(i)}>
          ＋ Add word
        </button>
      </div>
    )
  }
  return (
    <section
      ref={padRef as React.RefObject<HTMLElement>}
      data-wp-keep=""
      data-wp-press=""
      role="group"
      aria-label="Word pad"
      className={`wp-pad${wide ? ' wp-wide' : ''}${short ? ' wp-short' : ''}`}
      // A tick under the finger for every key and chip (Android only).
      onClickCapture={(e) => {
        if ((e.target as Element).closest?.('.wp-key, .wp-chip')) haptic()
      }}
    >
      <div className="wp-strip" aria-label="Suggestions">
        {shorten && (
          <button type="button" className="wp-chip wp-warn" aria-label={`${shorten.aria} (${shorten.count})`} onClick={onShorten}>
            {shorten.label} <span className="wp-count">{shorten.count}</span>
          </button>
        )}
        {strip.same && (
          <button
            type="button"
            className="wp-chip wp-same"
            aria-label={`Start from ${strip.same.identifier}: ${strip.same.name}`}
            onClick={onSame}
          >
            ↻ Same as {strip.same.identifier}
          </button>
        )}
        {strip.words.map((w, i) => (
          <button
            key={w}
            type="button"
            className={`wp-chip${strip.best && i === 0 ? ' wp-best' : ''}`}
            onClick={() => onWord(w)}
          >
            {w}
          </button>
        ))}
        {!strip.same && strip.words.length === 0 && (
          <span className="wp-none">Suggestions appear as you build the name</span>
        )}
      </div>
      <div ref={bodyRef} className="wp-body">
        {wide ? (
          <div className="wp-split">
            {numPane}
            <div className="wp-words">
              <div className="wp-vside">
                <div className="wp-vtabs" role="tablist" aria-label="Word tabs" aria-orientation="vertical">
                  {config.tabs.map((t, i) => tab(i + 1, t.n))}
                </div>
                <button type="button" className="wp-edit" onClick={onEdit}>
                  ✎ Edit
                </button>
              </div>
              <div className="wp-wscroll">{wordGrid(cat, 4)}</div>
            </div>
          </div>
        ) : cat === 0 ? (
          numPane
        ) : (
          wordGrid(cat, cols)
        )}
      </div>
      {!wide && (
        <div className="wp-catrow">
          <div className="wp-cats" role="tablist" aria-label="Word tabs">
            {tab(0, '123')}
            {config.tabs.map((t, i) => tab(i + 1, t.n))}
          </div>
          <button type="button" className="wp-edit" onClick={onEdit}>
            ✎ Edit
          </button>
        </div>
      )}
      <div className="wp-row">
        <button type="button" className="wp-key wp-fn" aria-label="Switch to keyboard" onClick={onKeys}>
          <Icon name="keyboard" size={20} />
          Keys
        </button>
        <button type="button" className="wp-key" onClick={onSpace}>
          space
        </button>
        <button type="button" className="wp-key wp-fn" aria-label="Delete word" onClick={onBack}>
          ⌫
        </button>
        <button type="button" className="wp-key wp-go" onClick={onDone}>
          Done
        </button>
      </div>
    </section>
  )
}

/**
 * The long-press menu: the word's other number and other case, above the
 * key or word pressed. Part of the pad (data-wp-keep), so choosing does not
 * put the pad away; a tap anywhere else, or Escape, closes it.
 */
function WordMenu({
  menu,
  onPick,
  onClose,
}: {
  menu: WordMenuState
  onPick: (form: string) => void
  onClose: () => void
}) {
  const forms = menu.forms
  const ref = useRef<HTMLDivElement>(null)
  const latest = useRef(onClose)
  latest.current = onClose
  // Focus goes into the menu (unless a text box has it: moving it would put
  // the phone's keyboard away), and back to what opened it on close.
  useEffect(() => {
    const from = menu.from
    if (!(document.activeElement instanceof HTMLInputElement)) {
      ref.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus({ preventScroll: true })
    }
    return () => {
      const a = document.activeElement
      if (from.isConnected && (!a || a === document.body)) from.focus({ preventScroll: true })
    }
  }, [menu.from])
  useEffect(() => {
    const down = (e: Event) => {
      const t = e.target as Node | null
      if (ref.current && t && !ref.current.contains(t)) latest.current()
    }
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        latest.current()
        return
      }
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'Home' && e.key !== 'End') return
      const items = [...(ref.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])]
      if (items.length === 0) return
      e.preventDefault()
      const at = items.indexOf(document.activeElement as HTMLElement)
      const to =
        e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : (at + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length
      items[to]!.focus()
    }
    document.addEventListener('pointerdown', down, true)
    document.addEventListener('keydown', key)
    return () => {
      document.removeEventListener('pointerdown', down, true)
      document.removeEventListener('keydown', key)
    }
  }, [])
  const vw = typeof window === 'undefined' ? 390 : window.innerWidth
  const width = 220
  const left = Math.max(8, Math.min(vw - width - 8, menu.rect.left + menu.rect.width / 2 - width / 2))
  const above = menu.rect.top > 140
  return (
    <div
      ref={ref}
      data-wp-keep=""
      data-wp-press=""
      role="menu"
      aria-label={`Change ${menu.word}`}
      className="fixed z-[55] flex flex-col gap-1 rounded-[14px] bg-surface border border-line p-1.5 shadow-lg"
      style={{
        left,
        width,
        ...(above
          ? { bottom: (typeof window === 'undefined' ? 800 : window.innerHeight) - menu.rect.top + 8 }
          : { top: menu.rect.bottom + 8 }),
      }}
    >
      {forms.map((f) => (
        <button
          key={f.label}
          type="button"
          role="menuitem"
          tabIndex={-1}
          onClick={() => onPick(f.value)}
          className="min-h-11 px-3 rounded-[10px] text-left text-[15px] text-fg bg-sunken flex items-center justify-between gap-2"
        >
          <span className="text-xs text-muted">{f.label}</span>
          <span className="truncate">{f.value}</span>
        </button>
      ))}
    </div>
  )
}

/**
 * How much of the layout viewport the on-screen keyboard covers, from
 * visualViewport; 0 with no keyboard up. iOS lays its keyboard over the page
 * without shrinking the layout viewport, so a toast fixed to the bottom would
 * sit behind it.
 */
function useKeyboardInset(): number {
  const read = () => {
    const vv = typeof window === 'undefined' ? null : window.visualViewport
    if (!vv) return 0
    const covered = window.innerHeight - (vv.offsetTop + vv.height)
    return covered > 80 ? Math.round(covered) : 0
  }
  const [kb, setKb] = useState(read)
  useEffect(() => {
    const vv = window.visualViewport
    if (!vv) return
    const on = () => setKb(read())
    vv.addEventListener('resize', on)
    vv.addEventListener('scroll', on)
    return () => {
      vv.removeEventListener('resize', on)
      vv.removeEventListener('scroll', on)
    }
  }, [])
  return kb
}

/** A short message, an Undo, or the offer to add a word the pad does not know. */
function Toast({
  toast,
  config,
  padOpen,
  onClose,
  onAdd,
}: {
  toast: ToastState
  config: WordPadConfig
  padOpen: boolean
  onClose: () => void
  onAdd: (word: string, tab: string) => void
}) {
  const [tab, setTab] = useState(config.tabs[0]?.n ?? '')
  const kb = useKeyboardInset()
  return (
    <div
      data-wp-keep=""
      role="status"
      className="fixed left-1/2 -translate-x-1/2 z-[60] max-w-[calc(100%-2rem)] w-max flex flex-wrap items-center gap-2 rounded-[14px] bg-fg text-ink pl-4 pr-2 py-2 text-[15px] shadow-lg"
      style={{
        bottom: padOpen
          ? 'calc(var(--wp-pad-h, 360px) + env(safe-area-inset-bottom) + 12px)'
          : kb > 0
            ? `${kb + 8}px`
            : 'calc(env(safe-area-inset-bottom) + 8rem)',
      }}
    >
      <span className="min-w-0">{toast.message}</span>
      {toast.undo && (
        <button
          type="button"
          className="min-h-11 px-3 rounded-[10px] bg-accent font-bold"
          onClick={() => {
            toast.undo!()
            onClose()
          }}
        >
          Undo
        </button>
      )}
      {toast.learn && (
        <>
          <select
            aria-label="Tab to add it to"
            value={tab}
            onChange={(e) => setTab(e.target.value)}
            className="min-h-11 rounded-[10px] bg-ink text-fg px-2"
          >
            {config.tabs.map((t) => (
              <option key={t.n} value={t.n}>
                {t.n}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="min-h-11 px-3 rounded-[10px] bg-accent font-bold"
            onClick={() => onAdd(toast.learn!, tab)}
          >
            Add
          </button>
          <button type="button" className="min-h-11 px-3 rounded-[10px] font-semibold" onClick={onClose}>
            No
          </button>
        </>
      )}
    </div>
  )
}
