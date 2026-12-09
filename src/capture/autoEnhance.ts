import { useSyncExternalStore } from 'react'
import { enhance, planEnhance, type EnhanceReport } from './enhance'
import { recordPush } from '../offline/pushlog'

/**
 * Where auto-enhance (capture/enhance.ts) meets the app: the per-device
 * switch, and the one encode step every upload photo goes through.
 *
 * Every photo that is listed is encoded here once, as the upload square,
 * before its first upload: in-app shots (a full photo, or the video-frame
 * fallback), gallery picks in the single listing and Bulk Add's photos. So
 * there is no extra upload, no server and no edit on TikTok afterwards. The
 * small tile copy Bulk Add makes of an already-encoded photo is not enhanced
 * again, and nor is a gallery photo this app already enhanced (it carries a
 * marker in the JPEG).
 *
 * It never costs a save. Any error leaves the photo exactly as it was drawn.
 * The work runs in row bands with a breath between them, so a shutter tap in
 * Bulk Add's continuous run is not held up behind it. Two runs in a row over
 * ENHANCE_BUDGET_MS (the first run of a page load, while the phone warms up,
 * does not count) pause it for this page load, and More says so. All of it
 * is counted (`window.__tikshopEnhance`, read by the UI audit and by hand on
 * a device) and sent to the backend Log once per reason.
 */

const KEY = 'tikshop.autoEnhance'

/** Over this a run counts as slow; two slow runs in a row pause enhancing for the page load. */
export const ENHANCE_BUDGET_MS = 300
/** Slow runs in a row that pause it. */
export const SLOW_RUNS_TO_PAUSE = 2
/**
 * Largest picture enhanced, in pixels. The upload square is 1080 x 1080
 * (1.17 MP); anything far bigger would be a caller's mistake and is left
 * alone rather than spending seconds on it.
 */
export const ENHANCE_MAX_PIXELS = 1600 * 1600
/**
 * JPEG quality of an upload photo, enhanced or not: the figure the app always
 * used. An enhanced photo comes out a little bigger (the nine real photos,
 * Chromium, 6 Dec: +4% to +12%, about 15-35 KB), a fraction of a second on a
 * slow connection, and keeps the weave and quilting detail a lower quality
 * would soften (review, 6 Dec).
 */
export const UPLOAD_QUALITY = 0.82
/** Rows enhanced between breaths (a quarter of the 1080 upload square). */
export const ENHANCE_BAND_ROWS = 270

/** On unless this device turned it off. */
export function readAutoEnhance(): boolean {
  try {
    return localStorage.getItem(KEY) !== 'off'
  } catch {
    return true
  }
}

let current = typeof window === 'undefined' ? true : readAutoEnhance()
const listeners = new Set<() => void>()
const notify = () => listeners.forEach((l) => l())

export function setAutoEnhance(on: boolean): void {
  current = on
  try {
    localStorage.setItem(KEY, on ? 'on' : 'off')
  } catch {
    // Private mode: it holds for this visit.
  }
  notify()
}

// Switched in another tab or window of the app (iPad Split View): follow it.
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e: StorageEvent) => {
    if (e.key !== KEY && e.key !== null) return
    const next = readAutoEnhance()
    if (next === current) return
    current = next
    notify()
  })
}

/** Whether new photos are enhanced on this device right now (the switch). */
export function autoEnhanceOn(): boolean {
  return current
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** The switch, re-rendering when it changes. */
export function useAutoEnhance(): boolean {
  return useSyncExternalStore(subscribe, autoEnhanceOn, () => true)
}

/** True once this page load paused enhancing because the phone was too slow. */
export function enhancePaused(): boolean {
  return stats().slow
}

/** enhancePaused, re-rendering when it changes. */
export function useEnhancePaused(): boolean {
  return useSyncExternalStore(subscribe, enhancePaused, () => false)
}

/** What enhancing has done this page load. */
export interface EnhanceStats {
  /** Photos saved enhanced. */
  done: number
  skipped: number
  errors: number
  /** Enhance runs timed (the first, cold one included). */
  runs: number
  /** Slow runs in a row, not counting the first. */
  slowInRow: number
  /** True once SLOW_RUNS_TO_PAUSE runs in a row went over budget: later photos are not enhanced. */
  slow: boolean
  /** The latest run: its size, and how long the pixels took to read, enhance and write back (breaths left out). */
  last: { width: number; height: number; ms: number; report?: EnhanceReport } | null
  maxMs: number
  problems: Record<string, number>
}

function stats(): EnhanceStats {
  const g = globalThis as { __tikshopEnhance?: EnhanceStats }
  g.__tikshopEnhance ??= {
    done: 0,
    skipped: 0,
    errors: 0,
    runs: 0,
    slowInRow: 0,
    slow: false,
    last: null,
    maxMs: 0,
    problems: {},
  }
  return g.__tikshopEnhance
}

/** This page load's enhance counts (read by the UI audit, and by hand on a device). */
export function enhanceStats(): EnhanceStats {
  return stats()
}

const reported = new Set<string>()

/** Counted, and sent to the backend Log once per reason per page load. */
function noteProblem(reason: string): void {
  const s = stats()
  s.problems[reason] = (s.problems[reason] ?? 0) + 1
  if (reported.has(reason)) return
  reported.add(reason)
  recordPush({
    t: Date.now(),
    action: 'camera',
    identifier: 'photo',
    ms: 0,
    outcome: 'error',
    probe: 'unknown',
    online: typeof navigator === 'undefined' ? true : navigator.onLine !== false,
    visibility: typeof document === 'undefined' ? 'visible' : document.visibilityState,
    error: `photo not enhanced: ${reason}`,
  })
}

/** Photos this page load that went out enhanced. */
const enhancedBlobs = new WeakSet<Blob>()

/** Was this photo enhanced before it was encoded? */
export function wasEnhanced(blob: Blob): boolean {
  return enhancedBlobs.has(blob)
}

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now())

/** A breath for the main thread: a tap or a preview frame waiting gets its turn. */
function breathe(): Promise<void> {
  const sch = (globalThis as { scheduler?: { yield?: () => Promise<void> } }).scheduler
  if (sch && typeof sch.yield === 'function') return sch.yield()
  return new Promise((resolve) => setTimeout(resolve, 0))
}

let readsTrue: boolean | null = null

/**
 * Does reading a canvas back give what was drawn? Not in a browser with
 * fingerprinting protection (Firefox resist-fingerprinting, Brave, Safari's
 * protection in private browsing), which can hand back noise or placeholder
 * pixels; enhancing those would write them into the upload. Checked once a
 * page load on a few known colours. If it cannot be checked here at all,
 * there is no reason to believe it is protected.
 */
export function canvasReadsTrue(): boolean {
  if (readsTrue !== null) return readsTrue
  readsTrue = true
  if (typeof document === 'undefined') return readsTrue
  const c = document.createElement('canvas')
  try {
    c.width = 4
    c.height = 2
    const x = c.getContext('2d', { willReadFrequently: true })
    if (!x || typeof x.getImageData !== 'function') return readsTrue
    const colours: [number, number, number][] = [
      [200, 40, 90],
      [13, 180, 250],
      [255, 255, 255],
      [0, 0, 0],
      [128, 128, 128],
      [250, 220, 10],
      [30, 90, 40],
      [120, 60, 200],
    ]
    colours.forEach(([r, g, b], i) => {
      x.fillStyle = `rgb(${r},${g},${b})`
      x.fillRect(i % 4, i >> 2, 1, 1)
    })
    const d = x.getImageData(0, 0, 4, 2).data
    readsTrue = colours.every(([r, g, b], i) => d[i * 4] === r && d[i * 4 + 1] === g && d[i * 4 + 2] === b)
  } catch {
    // The real read would throw too, and be counted as an error there.
  } finally {
    c.width = 0
    c.height = 0
  }
  return readsTrue
}

/**
 * Enhance what is drawn on a canvas, in place, in row bands with a breath
 * between them. True when the pixels were changed; false, with the canvas
 * exactly as drawn, for every other outcome. Never throws. No extra canvas:
 * one ImageData of the canvas's own size, dropped on return.
 */
export async function enhanceCanvas(ctx: CanvasRenderingContext2D, width: number, height: number): Promise<boolean> {
  const s = stats()
  const none = false
  if (s.slow) {
    s.skipped++
    return none
  }
  if (width * height > ENHANCE_MAX_PIXELS || width <= 0 || height <= 0) {
    s.skipped++
    noteProblem(`size ${width}x${height}`)
    return none
  }
  // A context that cannot read pixels back (some test doubles, a locked-down
  // browser) has nothing to enhance: not a fault.
  if (typeof ctx.getImageData !== 'function' || typeof ctx.putImageData !== 'function') {
    s.skipped++
    return none
  }
  if (!canvasReadsTrue()) {
    s.skipped++
    noteProblem('canvas read protected')
    return none
  }
  try {
    // Let a tap that is already waiting in first.
    await breathe()
    let t = now()
    const image = ctx.getImageData(0, 0, width, height)
    let ms = now() - t
    t = now()
    const plan = planEnhance(image.data, width, height)
    ms += now() - t
    if (!plan.run) {
      s.skipped++
      noteProblem(plan.report.skipped ?? 'not applied')
      return none
    }
    for (let y = 0; y < height; y += ENHANCE_BAND_ROWS) {
      await breathe()
      t = now()
      plan.run(y, y + ENHANCE_BAND_ROWS)
      ms += now() - t
    }
    t = now()
    ctx.putImageData(image, 0, 0)
    ms = Math.round(ms + now() - t)
    s.runs++
    s.last = { width, height, ms, report: plan.report }
    s.maxMs = Math.max(s.maxMs, ms)
    // The first run of a page load is cold (the JIT, the lookup tables): not held against the phone.
    if (s.runs > 1) {
      if (ms > ENHANCE_BUDGET_MS) s.slowInRow++
      else s.slowInRow = 0
      if (s.slowInRow >= SLOW_RUNS_TO_PAUSE) {
        s.slow = true
        noteProblem(`slow (${ms} ms at ${width}x${height}), paused for this session`)
        notify()
      }
    }
    return true
  } catch (e: unknown) {
    s.errors++
    noteProblem(`error: ${e instanceof Error ? e.message : String(e)}`)
    // putImageData is the last step and writes all or nothing, so a throw
    // anywhere leaves the canvas as it was drawn.
    return none
  }
}

/**
 * The marker an enhanced JPEG carries: a comment segment just after the
 * start of image, spliced in without re-encoding. A photo saved from the app
 * and picked again from the gallery is then not enhanced a second time
 * (enhancing again would brighten and saturate it further). Sites that strip
 * metadata (TikTok) drop it; it only has to survive the app's own files.
 */
const MARK = 'tikshop-enhanced'

function markSegment(): Uint8Array {
  const text = new TextEncoder().encode(MARK)
  const seg = new Uint8Array(4 + text.length)
  seg[0] = 0xff
  seg[1] = 0xfe
  seg[2] = (text.length + 2) >> 8
  seg[3] = (text.length + 2) & 255
  seg.set(text, 4)
  return seg
}

async function bytesOf(blob: Blob, n: number): Promise<Uint8Array | null> {
  try {
    const part = blob.slice(0, n)
    if (typeof part.arrayBuffer === 'function') return new Uint8Array(await part.arrayBuffer())
    return await new Promise((resolve) => {
      const r = new FileReader()
      r.onload = () => resolve(r.result instanceof ArrayBuffer ? new Uint8Array(r.result) : null)
      r.onerror = () => resolve(null)
      r.readAsArrayBuffer(part)
    })
  } catch {
    return null
  }
}

/** The JPEG with the marker in, or the blob as it was if it is not a JPEG. */
async function withMark(blob: Blob): Promise<Blob> {
  const head = await bytesOf(blob, 2)
  if (!head || head[0] !== 0xff || head[1] !== 0xd8) return blob
  return new Blob([blob.slice(0, 2), markSegment() as BlobPart, blob.slice(2)], { type: blob.type || 'image/jpeg' })
}

/** Does this file carry the marker (a JPEG this app already enhanced)? Reads only its first headers. */
export async function isMarkedEnhanced(blob: Blob): Promise<boolean> {
  const b = await bytesOf(blob, 4096)
  if (!b || b[0] !== 0xff || b[1] !== 0xd8) return false
  const want = new TextEncoder().encode(MARK)
  let i = 2
  while (i + 4 <= b.length && b[i] === 0xff) {
    const marker = b[i + 1] as number
    if (marker === 0xda || marker === 0xd9) break // image data starts: no more headers
    const len = ((b[i + 2] as number) << 8) | (b[i + 3] as number)
    if (len < 2) break
    if (marker === 0xfe && len - 2 >= want.length && want.every((c, k) => b[i + 4 + k] === c)) return true
    i += 2 + len
  }
  return false
}

/**
 * The upload JPEG of a canvas already drawn at its final size: enhanced first
 * when `enhance` (default: the switch), then encoded. The caller owns and
 * releases the canvas.
 */
export async function encodeUploadJpeg(
  canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
  opts: { enhance?: boolean; quality?: number } = {},
): Promise<Blob> {
  const wanted = opts.enhance ?? autoEnhanceOn()
  const enhanced = wanted && (await enhanceCanvas(ctx, canvas.width, canvas.height))
  const encoded = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error('Failed to encode the photo as JPEG.'))),
      'image/jpeg',
      opts.quality ?? UPLOAD_QUALITY,
    )
  })
  if (!enhanced) return encoded
  // Counted once the photo exists, so a failed encode that falls back to
  // another path is not counted twice.
  stats().done++
  const blob = await withMark(encoded)
  enhancedBlobs.add(blob)
  return blob
}

/**
 * Warm the enhance up on a tiny picture while the app is idle, so the first
 * real photo does not pay for the JIT and the lookup tables.
 */
export function warmEnhance(): void {
  try {
    const n = 64
    const px = new Uint8ClampedArray(n * n * 4)
    for (let i = 0; i < px.length; i += 4) {
      const v = 60 + ((i >> 2) % 150)
      px[i] = v + 10
      px[i + 1] = v
      px[i + 2] = v - 10
      px[i + 3] = 255
    }
    enhance(px, n, n)
  } catch {
    // Only a warm-up.
  }
}

if (typeof window !== 'undefined') {
  const idle = (window as { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number }).requestIdleCallback
  if (typeof idle === 'function') idle.call(window, warmEnhance, { timeout: 5000 })
  else setTimeout(warmEnhance, 1500)
}
