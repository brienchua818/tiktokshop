import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { useDismiss } from '../ui/useDismiss'
import { applyOps, diffOps, LIMITS, usageOf, type WordPadConfig, type WordPadOp } from './logic'
import { editWordPad, readOpenWith, useWordPad, writeOpenWith, type OpenWith } from './store'

/**
 * Customise the word pad (from "✎ Edit" or a "＋ Add word" key).
 *
 * Tabs and words are the TEAM's: every change here is an op sent to the
 * backend and merged there (WordPad.gs), so it says so in the header. The
 * one setting that is this device's alone — what the name field opens with —
 * is labelled as such and kept in localStorage.
 *
 * Sections: one per tab (its words), "123 keys" (the keys beside the numbers,
 * and the sizes), and "Tabs & settings". Every list reorders by dragging its
 * ≡ handle, or with the keyboard: tap the handle to lift the row, then the
 * arrow keys. Every removal offers Undo.
 */
export default function Customise({
  config,
  section,
  focusAdd,
  onSection,
  onToast,
  onClose,
}: {
  config: WordPadConfig
  /** 1..n a tab, 0 the 123 keys, -1 tabs & settings. */
  section: number
  focusAdd: boolean
  onSection: (section: number) => void
  onToast: (message: string, undo?: () => void) => void
  onClose: () => void
}) {
  useDismiss(onClose)
  const { refused, model } = useWordPad()
  const [openWith, setOpenWith] = useState<OpenWith>(readOpenWith)
  const [resetArmed, setResetArmed] = useState(false)
  const sec = section > config.tabs.length ? -1 : section
  const tab = sec >= 1 ? config.tabs[sec - 1]! : null

  const pick = (s: number) => {
    setResetArmed(false)
    onSection(s)
  }

  const where = (word: string) =>
    config.tabs.find((t) => t.w.some((w) => w.toLowerCase() === word.trim().toLowerCase()))

  return (
    <div
      data-wp-keep=""
      role="dialog"
      aria-modal="true"
      aria-label="Customise word pad"
      className="fixed inset-0 z-50 bg-ink flex flex-col"
      style={{ paddingTop: 'env(safe-area-inset-top)' }}
    >
      <div className="flex items-center gap-3 px-4 py-3 border-b border-line bg-surface">
        <h2 className="flex-1 min-w-0 text-lg font-semibold text-fg">
          Customise word pad
          <small className="block text-xs font-normal text-muted">Words and tabs are shared with the whole team</small>
        </h2>
        <button
          type="button"
          onClick={onClose}
          className="min-h-11 px-4 rounded-[12px] bg-accent text-[15px] font-semibold text-white"
        >
          Done
        </button>
      </div>

      {/* The section chips sit above the list on screen and after it in the
          document, so a keyboard or switch user reaches the list first and
          the chips do not reset it under them. */}
      <div data-wp-sheet-main="" className="flex-1 min-h-0 flex flex-col">
        <div
          className="order-2 flex-1 min-h-0 overflow-y-auto px-4"
          style={{ paddingBottom: 'calc(24px + env(safe-area-inset-bottom))' }}
        >
          <div className="max-w-[760px] mx-auto space-y-3.5">
            {refused && (
              <p role="alert" className="text-xs text-bad">
                {refused}
              </p>
            )}

            {tab && (() => {
              // Words the team has not used in 30 days, by the backend's count
              // (a word it did not count, e.g. added since, is never one).
              // Not the Offer tab, nor a joining word ("with", "w/", "&"):
              // those are used in ways a count cannot see.
              if (/^offers?$/i.test(tab.n.trim())) return null
              const unused = tab.w.filter(
                (w) => usageOf(model, w)?.month === 0 && !/^(with|w\/|&|and|of|for|-)$/i.test(w.trim()),
              )
              if (unused.length === 0) return null
              return (
                <button
                  type="button"
                  className="w-full min-h-11 px-4 rounded-[12px] border border-line bg-surface text-[15px] font-semibold text-fg2"
                  onClick={() => {
                    const tabName = tab.n
                    const at = unused.map((word) => ({ word, to: tab.w.indexOf(word) })).sort((a, b) => a.to - b.to)
                    editWordPad(unused.map((word) => ({ op: 'removeWord', tab: tabName, word })))
                    onToast(`Removed ${unused.length} unused word${unused.length === 1 ? '' : 's'}`, () =>
                      editWordPad(at.map(({ word, to }) => ({ op: 'addWord', tab: tabName, word, to }))),
                    )
                  }}
                >
                  Remove unused ({unused.length})
                </button>
              )
            })()}

            {tab && (
              <List
                key={`w-${tab.n}`}
                meta={(word) => <UsageTag use={usageOf(model, word)} />}
                title={`Words in ${tab.n} — drag ≡ to set the order they show`}
                items={tab.w}
                placeholder="Add a word"
                max={LIMITS.word}
                autoFocusAdd={focusAdd}
                full={tab.w.length >= LIMITS.wordsPerTab ? `${tab.n} is full (${LIMITS.wordsPerTab} words)` : ''}
                onAdd={(v) => {
                  const there = where(v)
                  if (there) return `Already in ${there.n}: “${there.w.find((w) => w.toLowerCase() === v.toLowerCase()) ?? v}”`
                  editWordPad([{ op: 'addWord', tab: tab.n, word: v }])
                  return null
                }}
                onMove={(from, to) => editWordPad([{ op: 'moveWord', tab: tab.n, word: tab.w[from]!, to }])}
                onRemove={(i) => {
                  const word = tab.w[i]!
                  const tabName = tab.n
                  editWordPad([{ op: 'removeWord', tab: tabName, word }])
                  onToast(`Removed “${word}”`, () => editWordPad([{ op: 'addWord', tab: tabName, word, to: i }]))
                }}
              />
            )}

            {sec === 0 && (
              <>
                <ListOfStrings
                  title="Keys beside the numbers (the first 9 show)"
                  list="units"
                  items={config.units}
                  max={LIMITS.unit}
                  limit={LIMITS.units}
                  onToast={onToast}
                />
                <ListOfStrings
                  title="Sizes"
                  list="sizes"
                  items={config.sizes}
                  max={LIMITS.size}
                  limit={LIMITS.sizes}
                  onToast={onToast}
                />
              </>
            )}

            {sec === -1 && (
              <>
                <List
                  title="Tabs, in the order they show"
                  items={config.tabs.map((t) => t.n)}
                  placeholder="New tab name"
                  max={LIMITS.tabName}
                  rename={(i, v) => {
                    const from = config.tabs[i]!.n
                    if (
                      v.toLowerCase() !== from.toLowerCase() &&
                      config.tabs.some((t) => t.n.toLowerCase() === v.toLowerCase())
                    ) {
                      return `There is already a tab called ${v}`
                    }
                    if (v !== from) editWordPad([{ op: 'renameTab', from, to: v }])
                    return null
                  }}
                  full={config.tabs.length >= LIMITS.tabs ? `At most ${LIMITS.tabs} tabs` : ''}
                  onAdd={(v) => {
                    if (config.tabs.some((t) => t.n.toLowerCase() === v.toLowerCase()))
                      return `There is already a tab called ${v}`
                    editWordPad([{ op: 'addTab', name: v }])
                    return null
                  }}
                  onMove={(from, to) => editWordPad([{ op: 'moveTab', name: config.tabs[from]!.n, to }])}
                  onRemove={(i) => {
                    if (config.tabs.length < 2) return
                    const t = config.tabs[i]!
                    editWordPad([{ op: 'removeTab', name: t.n }])
                    onToast(`Removed the ${t.n} tab`, () =>
                      editWordPad([
                        { op: 'addTab', name: t.n, to: i },
                        ...t.w.map(
                          (word, j): WordPadOp => ({
                            op: 'addWord',
                            tab: t.n,
                            word,
                            to: j,
                          }),
                        ),
                      ]),
                    )
                  }}
                />

                <div className="bg-surface border border-line rounded-[16px] overflow-hidden">
                  <h3 className="text-xs font-semibold text-muted px-3.5 pt-3 pb-1.5">Settings</h3>
                  <div className="flex items-center justify-between gap-3 px-3.5 py-3 border-t border-line text-[15px] text-fg">
                    <span className="min-w-0">
                      Name field opens with
                      <small className="block text-xs text-muted">This device only</small>
                    </span>
                    <Segment
                      label="Name field opens with"
                      options={[
                        ['keyboard', 'Keyboard'],
                        ['pad', 'Word pad'],
                      ]}
                      value={openWith}
                      onChange={(v) => {
                        setOpenWith(v as OpenWith)
                        writeOpenWith(v as OpenWith)
                      }}
                    />
                  </div>
                  <div className="flex items-center justify-between gap-3 px-3.5 py-3 border-t border-line text-[15px] text-fg">
                    <span className="min-w-0">
                      Jump to the likely next tab
                      <small className="block text-xs text-muted">For the whole team</small>
                    </span>
                    <Segment
                      label="Jump to the likely next tab"
                      options={[
                        ['on', 'On'],
                        ['off', 'Off'],
                      ]}
                      value={config.jump ? 'on' : 'off'}
                      onChange={(v) => editWordPad([{ op: 'setJump', value: v === 'on' }])}
                    />
                  </div>
                </div>

                <button
                  type="button"
                  className="w-full min-h-11 px-4 rounded-[12px] border border-line bg-surface text-[15px] font-semibold text-bad"
                  onClick={() => {
                    if (!resetArmed) {
                      setResetArmed(true)
                      return
                    }
                    setResetArmed(false)
                    const before = config
                    editWordPad([{ op: 'reset' }])
                    const after = applyOps(before, [{ op: 'reset' }]).config
                    onToast('Reset for the whole team', () => editWordPad(diffOps(after, before)))
                  }}
                >
                  {resetArmed ? 'Tap again: reset for the whole team' : 'Reset all words to the suggested set'}
                </button>
              </>
            )}
          </div>
        </div>
        <div className="order-1 flex gap-1.5 overflow-x-auto px-4 py-2.5 shrink-0" style={{ scrollbarWidth: 'none' }}>
          {config.tabs.map((t, i) => (
            <SectionChip key={t.n} on={sec === i + 1} onClick={() => pick(i + 1)} label={t.n} />
          ))}
          <SectionChip on={sec === 0} onClick={() => pick(0)} label="123 keys" />
          <SectionChip on={sec === -1} onClick={() => pick(-1)} label="Tabs & settings" />
        </div>
      </div>
    </div>
  )
}

/** "12× this week", "3× in 30 days", or a muted "not used in 30 days". */
function UsageTag({ use }: { use: { week: number; month: number } | null }) {
  if (!use) return null
  if (use.month === 0)
    return (
      <span className="shrink-0 px-1.5 rounded-[6px] border border-line text-xs text-muted whitespace-nowrap">
        not used in 30 days
      </span>
    )
  return (
    <span className="shrink-0 text-xs text-muted whitespace-nowrap">
      {use.week > 0 ? `${use.week}× this week` : `${use.month}× in 30 days`}
    </span>
  )
}

function SectionChip({ on, onClick, label }: { on: boolean; onClick: () => void; label: string }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      className={`shrink-0 min-h-11 px-3 rounded-[10px] text-[15px] font-semibold whitespace-nowrap border ${
        on ? 'bg-fg text-ink border-transparent' : 'bg-surface text-fg border-line'
      }`}
    >
      {label}
    </button>
  )
}

function Segment({
  label,
  options,
  value,
  onChange,
}: {
  label: string
  options: [string, string][]
  value: string
  onChange: (v: string) => void
}) {
  return (
    <div role="group" aria-label={label} className="flex shrink-0 rounded-[10px] bg-sunken p-0.5">
      {options.map(([v, text]) => (
        <button
          key={v}
          type="button"
          aria-pressed={value === v}
          onClick={() => onChange(v)}
          className={`min-h-11 min-w-12 px-3 rounded-[8px] text-sm font-semibold ${value === v ? 'bg-chip2 text-fg' : 'text-muted'}`}
        >
          {text}
        </button>
      ))}
    </div>
  )
}

/** The units or the sizes: each change replaces the whole (short) list. */
function ListOfStrings({
  title,
  list,
  items,
  max,
  limit,
  onToast,
}: {
  title: string
  list: 'units' | 'sizes'
  items: string[]
  max: number
  limit: number
  onToast: (message: string, undo?: () => void) => void
}) {
  const set = (values: string[]) => editWordPad([{ op: 'setList', list, values }])
  return (
    <List
      title={title}
      items={items}
      placeholder={list === 'units' ? 'Add a key' : 'Add a size'}
      max={max}
      full={items.length >= limit ? `At most ${limit}` : ''}
      onAdd={(v) => {
        if (items.some((x) => x.toLowerCase() === v.toLowerCase())) return 'Already in this list'
        set([...items, v])
        return null
      }}
      onMove={(from, to) => {
        const next = items.slice()
        const [x] = next.splice(from, 1)
        next.splice(to, 0, x!)
        set(next)
      }}
      onRemove={(i) => {
        const before = items.slice()
        set(items.filter((_, j) => j !== i))
        onToast(`Removed “${before[i]}”`, () => set(before))
      }}
    />
  )
}

/**
 * One list: ≡ handle, the item (or a rename box), Remove; an add row under it.
 *
 * Dragging the handle moves the row live and commits on release. Tapping it
 * lifts the row for the arrow keys, so the order can be set without a drag.
 */
/** What TikTok refuses in a name: emoji, Chinese and other non-Latin letters. */
const NOT_IN_A_NAME = /[^\u0020-\u024F\u2018\u2019\u201C\u201D\u2013\u2014]/u

function List({
  title,
  items,
  placeholder,
  max,
  full,
  autoFocusAdd = false,
  rename,
  meta,
  onAdd,
  onMove,
  onRemove,
}: {
  title: string
  items: string[]
  placeholder: string
  max: number
  full: string
  autoFocusAdd?: boolean
  rename?: (index: number, value: string) => string | null
  /** Something small after an item, e.g. how often it was used. */
  meta?: (item: string, index: number) => ReactNode
  onAdd: (value: string) => string | null
  onMove: (from: number, to: number) => void
  onRemove: (index: number) => void
}) {
  const [msg, setMsg] = useState('')
  const [draft, setDraft] = useState('')
  const [lifted, setLifted] = useState<number | null>(null)
  const [drag, setDrag] = useState<{ from: number; over: number } | null>(null)
  const rows = useRef<(HTMLDivElement | null)[]>([])
  const addRef = useRef<HTMLInputElement>(null)
  const moved = useRef(false)

  useEffect(() => {
    if (autoFocusAdd) addRef.current?.focus()
  }, [autoFocusAdd])

  // The order on screen while dragging: the row follows the finger.
  const order = items.map((_, i) => i)
  // A row keeps its key when it moves, so the ≡ handle keeps focus while
  // the arrow keys move it.
  const seenKeys = new Map<string, number>()
  const keys = items.map((it) => {
    const n = seenKeys.get(it) ?? 0
    seenKeys.set(it, n + 1)
    return n ? `${it}#${n}` : it
  })
  if (drag && drag.from !== drag.over) {
    const [x] = order.splice(drag.from, 1)
    order.splice(drag.over, 0, x!)
  }

  const add = () => {
    const v = draft.replace(/\s+/g, ' ').trim()
    if (!v) {
      setMsg('Type it in the box first')
      addRef.current?.focus()
      return
    }
    if (v.length > max) return setMsg(`At most ${max} characters: this is ${v.length}. Shorten it first.`)
    // Every word ends up in a name, and TikTok refuses emoji and non-English
    // letters there: refused here, before the whole team gets it.
    if (NOT_IN_A_NAME.test(v)) return setMsg('No emoji or non-English letters: TikTok refuses them in names.')
    if (full) return setMsg(full)
    const problem = onAdd(v)
    if (problem) return setMsg(problem)
    setMsg('')
    setDraft('')
    addRef.current?.focus()
  }

  const overIndex = useCallback((y: number) => {
    let best = 0
    rows.current.forEach((el, i) => {
      if (!el) return
      const r = el.getBoundingClientRect()
      if (y > r.top + r.height / 2) best = i
    })
    return best
  }, [])

  return (
    <div className="bg-surface border border-line rounded-[16px] overflow-hidden">
      <h3 className="text-xs font-semibold text-muted px-3.5 pt-3 pb-1.5">{title}</h3>
      {order.map((i, pos) => {
        const item = items[i]!
        const isLifted = lifted === i || drag?.from === i
        return (
          <div
            key={keys[i]}
            ref={(el) => {
              rows.current[pos] = el
            }}
            className={`flex items-center gap-1.5 min-h-13 pl-0.5 pr-1.5 border-t border-line bg-surface ${
              isLifted ? 'relative z-[1] shadow-lg rounded-[10px] outline outline-2 outline-accent' : ''
            }`}
          >
            <button
              type="button"
              aria-label={`Move ${item}`}
              aria-pressed={lifted === i}
              className="w-11 min-h-12 text-xl text-muted cursor-grab"
              style={{ touchAction: 'none' }}
              onPointerDown={(e) => {
                e.preventDefault()
                moved.current = false
                try {
                  e.currentTarget.setPointerCapture(e.pointerId)
                } catch {
                  /* not every pointer can be captured */
                }
                setDrag({ from: i, over: pos })
              }}
              onPointerMove={(e) => {
                if (!drag) return
                const over = overIndex(e.clientY)
                if (over !== drag.over) {
                  moved.current = true
                  setDrag({ ...drag, over })
                }
              }}
              onPointerUp={() => {
                if (drag && drag.over !== drag.from) onMove(drag.from, drag.over)
                setDrag(null)
              }}
              onPointerCancel={() => setDrag(null)}
              onClick={(e) => {
                if (moved.current) {
                  moved.current = false
                  return
                }
                // The pointerdown above is cancelled (for the drag), so the
                // tap did not focus the handle: focus it, for the arrow keys.
                e.currentTarget.focus()
                setLifted(lifted === i ? null : i)
              }}
              onKeyDown={(e) => {
                if (lifted !== i) return
                const to = e.key === 'ArrowUp' ? i - 1 : e.key === 'ArrowDown' ? i + 1 : -2
                if (to === -2) return
                e.preventDefault()
                if (to < 0 || to >= items.length) return
                onMove(i, to)
                setLifted(to)
              }}
            >
              ≡
            </button>
            {rename ? (
              <input
                defaultValue={item}
                aria-label={`Rename ${item}`}
                maxLength={max}
                className="flex-1 min-w-0 h-11 px-2.5 rounded-[10px] border border-line bg-sunken text-base text-fg outline-none focus:border-accent"
                onKeyDown={(e) => {
                  if (e.key === 'Enter') e.currentTarget.blur()
                }}
                onBlur={(e) => {
                  const v = e.currentTarget.value.replace(/\s+/g, ' ').trim()
                  if (!v || v === item) {
                    e.currentTarget.value = item
                    return
                  }
                  const problem = rename(i, v)
                  if (problem) {
                    setMsg(problem)
                    e.currentTarget.value = item
                  } else setMsg('')
                }}
              />
            ) : (
              <span className="flex-1 min-w-0 truncate text-base text-fg px-1">{item}</span>
            )}
            {meta?.(item, i)}
            <button
              type="button"
              aria-label={`Remove ${item}`}
              disabled={!!rename && items.length < 2}
              className="min-h-11 px-2.5 text-sm font-semibold text-bad disabled:opacity-40"
              onClick={() => onRemove(i)}
            >
              Remove
            </button>
          </div>
        )
      })}
      <div className="flex gap-2 px-3 py-2.5 border-t border-line">
        <input
          ref={addRef}
          value={draft}
          placeholder={placeholder}
          aria-label={placeholder}
          onChange={(e) => {
            const v = e.target.value
            setDraft(v)
            // Said as it happens, not cut silently (a paste used to be).
            const len = v.replace(/\s+/g, ' ').trim().length
            setMsg(len > max ? `At most ${max} characters: this is ${len}.` : '')
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              add()
            }
          }}
          className="flex-1 min-w-0 h-11 px-3 rounded-[11px] border border-line bg-sunken text-base text-fg outline-none focus:border-accent"
        />
        <button
          type="button"
          onClick={add}
          className="min-h-11 px-4 rounded-[12px] bg-accent text-[15px] font-semibold text-white"
        >
          Add
        </button>
      </div>
      <p className="text-xs text-bad px-3.5 empty:hidden pb-2.5" role="status" aria-live="polite">
        {msg}
      </p>
    </div>
  )
}
