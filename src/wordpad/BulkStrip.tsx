import { useEffect, useMemo, useRef } from 'react'
import { contextTokens, predict, tabOf, tokensOf } from './logic'
import { ensureWordPad, rememberWord, useWordPad } from './store'
import { haptic, type EarlierName } from './WordPad'

/**
 * Bulk Add's per-photo design strip (Studio, Brien approved 5 Dec).
 *
 * The shared name is set once with the word pad; what differs per photo is
 * tapped here, one word at a time, for the photo that is active (ringed in
 * the grid). It sits inline in the grid, after the row with the active photo,
 * so it scrolls with the sheet and never fights the iOS keyboard.
 *
 *   - Predicted words first (this listing's names, this batch's designs so
 *     far, then the team's), then the chosen tab's words in their order.
 *   - "×3" on a word already used in this batch: repeats are fine, it only
 *     says so.
 *   - With "Auto next" on (the default) a word names this photo and moves to
 *     the next unnamed one: sixty photos, about sixty taps.
 *   - Next › moves on without a word; Undo takes back the last tap.
 *
 * The chips cancel pointerdown/mousedown, so a design box being typed in
 * keeps its focus and the iOS keyboard stays up.
 */

export interface StripTile {
  id: number
  identifier: string
  design: string
}

const prevent = (e: { preventDefault: () => void }) => e.preventDefault()

const isAcronym = (w: string) => w.length > 1 && w === w.toUpperCase() && /[A-Z]/.test(w)

/** The team's casing for a word in a design: lower case after the shared name. */
function designWord(w: string, first: boolean): string {
  if (isAcronym(w)) return w
  const low = w.toLowerCase()
  return first ? low[0]!.toUpperCase() + low.slice(1) : low
}

/** The next photo without a design after `from`, wrapping; null when every one has one. */
export function nextUnnamed(tiles: readonly StripTile[], from: number, skip?: number): number | null {
  for (let k = 1; k <= tiles.length; k++) {
    const i = (from + k) % tiles.length
    if (tiles[i]!.id === skip) continue
    if (!tiles[i]!.design.trim()) return tiles[i]!.id
  }
  return null
}

export default function BulkStrip({
  name,
  tiles,
  activeId,
  earlier,
  tab: tabName,
  busy,
  onActive,
  onDesign,
  onTab,
  onRemove,
  auto,
  onAuto,
  canUndo,
  onTapped,
  onUndo,
  follow = true,
}: {
  /** The shared name every photo starts with. */
  name: string
  tiles: readonly StripTile[]
  activeId: number
  earlier: readonly EarlierName[]
  /** The last tab chosen (kept with the batch's details), if any. */
  tab?: string
  busy: boolean
  /** Make a photo active; `focus` moves the keyboard to its design box too. */
  onActive: (id: number, focus: boolean) => void
  onDesign: (id: number, design: string) => void
  onTab: (tab: string) => void
  /** Remove a photo; the owner keeps it for Undo. */
  onRemove: (id: number) => void
  /**
   * Auto next and Undo are held by the owner: the strip is remounted when the
   * active photo moves to another grid row, and must not lose them.
   */
  auto: boolean
  onAuto: (auto: boolean) => void
  canUndo: boolean
  /** A word was tapped for photo `id`, whose design was `before`. */
  onTapped: (id: number, before: string) => void
  onUndo: () => void
  /**
   * Scroll the strip into view as it moves. Off while Bulk Add's camera is
   * open: the strip appearing under the first shot pulled the sheet down and
   * hid Take on a small phone (review, 5 Dec).
   */
  follow?: boolean
}) {
  const { config, model } = useWordPad()
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => ensureWordPad(), [])

  const index = Math.max(
    0,
    tiles.findIndex((t) => t.id === activeId),
  )
  const active = tiles[index]!
  const named = tiles.filter((t) => t.design.trim()).length

  // Keep the strip in view as it moves from row to row.
  useEffect(() => {
    if (follow) ref.current?.scrollIntoView?.({ block: 'nearest' })
    // Only when the active photo moves, not when following is turned back on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeId])

  // Every design so far, joined to the shared name: this batch's names, so a
  // word just tapped ranks for the next photo.
  const designs = tiles.map((t) => t.design.trim()).join('\n')
  const batchNames = useMemo(
    () =>
      designs
        .split('\n')
        .filter(Boolean)
        .map((d) => `${name.trim()} ${d}`.trim()),
    [designs, name],
  )
  const earlierNames = useMemo(() => earlier.map((e) => e.name), [earlier])

  // Only the active photo's predictions are worked out.
  const preds = useMemo(() => {
    const ctx = contextTokens(`${name.trim()} ${active.design.trim()}`.trim() + ' ', config)
    return predict(ctx.length ? ctx : [], { config, model, earlier: [...earlierNames, ...batchNames], n: 5 }).filter(
      (w) => !/^\(?\d/.test(w),
    )
  }, [name, active.design, config, model, earlierNames, batchNames])

  // How many photos in this batch already have each word.
  const used = useMemo(() => {
    const m = new Map<string, number>()
    for (const d of designs.split('\n')) {
      if (!d) continue
      for (const t of new Set(tokensOf(d, config).map((x) => x.toLowerCase()))) m.set(t, (m.get(t) ?? 0) + 1)
    }
    return m
  }, [designs, config])

  const chosen = tabName ? config.tabs.findIndex((t) => t.n.toLowerCase() === tabName.toLowerCase()) : -1
  const guessed = preds.length ? tabOf(config, preds[0]!) : -1
  const tabIdx = chosen >= 0 ? chosen : guessed >= 0 ? guessed : 0
  const tab = config.tabs[tabIdx]
  const predSet = new Set(preds.map((w) => w.toLowerCase()))
  const words = (tab?.w ?? []).filter((w) => !predSet.has(w.toLowerCase()))

  function tap(w: string) {
    if (busy) return
    haptic()
    const before = active.design
    const first = !name.trim() && !before.trim()
    const word = designWord(w, first)
    const design = before.trim() ? `${before.trim()} ${word}` : word
    onDesign(active.id, design)
    onTapped(active.id, before)
    rememberWord(w)
    if (auto) {
      const typing = document.activeElement instanceof HTMLInputElement && document.activeElement.dataset.bulkDesign !== undefined
      const next = nextUnnamed(tiles, index, active.id)
      if (next !== null) onActive(next, typing)
    }
  }

  function next() {
    const typing = document.activeElement instanceof HTMLInputElement && document.activeElement.dataset.bulkDesign !== undefined
    const n = nextUnnamed(tiles, index, active.id)
    const id = n ?? tiles[(index + 1) % tiles.length]!.id
    onActive(id, typing)
  }

  const chip = (w: string, best: boolean) => {
    const n = used.get(w.toLowerCase()) ?? 0
    return (
      <button
        key={`${best ? 'p' : 'w'}-${w}`}
        type="button"
        disabled={busy}
        onClick={() => tap(w)}
        aria-label={`${w} for ${active.identifier}${n ? `, on ${n} already` : ''}`}
        className={`min-h-11 min-w-11 max-w-full px-3 rounded-[12px] border text-[15px] text-fg bg-surface truncate disabled:opacity-40 ${
          best ? 'border-accent' : 'border-line'
        }`}
      >
        {w}
        {n > 0 && <span className="ml-1 text-xs text-muted">×{n}</span>}
      </button>
    )
  }

  return (
    <div
      ref={ref}
      className="col-span-full rounded-[16px] border border-line2 bg-sunken p-2 space-y-2"
      role="group"
      aria-label={`Design words for ${active.identifier}`}
      onPointerDown={prevent}
      onMouseDown={prevent}
    >
      <div className="flex items-center gap-2 min-w-0">
        <p className="flex-1 min-w-0 truncate text-xs text-muted">
          <span className="font-mono text-identifier">{active.identifier}</span> · {named} of {tiles.length} named
        </p>
        <button
          type="button"
          onClick={next}
          className="shrink-0 min-h-11 px-3 rounded-[12px] bg-chip2 text-sm font-semibold text-fg"
        >
          Next ›
        </button>
      </div>

      <div role="tablist" aria-label="Word tabs" className="flex gap-1 overflow-x-auto" style={{ scrollbarWidth: 'none' }}>
        {config.tabs.map((t, i) => (
          <button
            key={t.n}
            type="button"
            role="tab"
            aria-selected={i === tabIdx}
            onClick={() => onTab(t.n)}
            className={`shrink-0 min-h-11 px-3 rounded-[10px] text-sm font-semibold whitespace-nowrap ${
              i === tabIdx ? 'bg-chip2 text-fg' : 'text-muted'
            }`}
          >
            {t.n}
          </button>
        ))}
      </div>

      <div className="flex flex-wrap gap-1.5" aria-label="Words">
        {preds.map((w) => chip(w, true))}
        {words.map((w) => chip(w, false))}
      </div>

      <div className="flex items-center gap-2 flex-wrap">
        <button
          type="button"
          aria-pressed={auto}
          onClick={() => onAuto(!auto)}
          className={`min-h-11 px-3 rounded-[12px] border text-sm ${auto ? 'border-accent text-fg' : 'border-line text-muted'}`}
        >
          Auto next
        </button>
        {canUndo && (
          <button
            type="button"
            disabled={busy}
            onClick={onUndo}
            className="min-h-11 px-3 rounded-[12px] border border-line text-sm text-fg2 disabled:opacity-40"
          >
            Undo
          </button>
        )}
        <span className="flex-1" />
        <button
          type="button"
          disabled={busy}
          onClick={() => onRemove(active.id)}
          aria-label={`Remove photo ${active.identifier}`}
          className="min-h-11 px-3 rounded-[12px] text-sm font-semibold text-bad disabled:opacity-40"
        >
          Remove photo
        </button>
      </div>
    </div>
  )
}
