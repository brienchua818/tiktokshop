import { useSyncExternalStore } from 'react'
import { enhance, type EnhanceReport } from './enhance'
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
 * again.
 *
 * It never costs a save. Any error leaves the photo exactly as it was drawn;
 * a run over ENHANCE_BUDGET_MS keeps its result (the time is already spent)
 * but this page load stops enhancing, so a slow phone pays once, not per
 * photo. Both are counted (`window.__tikshopEnhance`, read by the UI audit
 * and by hand on a device) and sent to the backend Log once per reason.
 */

const KEY = 'tikshop.autoEnhance'

/** Over this a run counts as slow, and the page load enhances no more photos. */
export const ENHANCE_BUDGET_MS = 300
/**
 * Largest picture enhanced, in pixels. The upload square is 1080 x 1080
 * (1.17 MP); anything far bigger would be a caller's mistake and is left
 * alone rather than spending seconds on it.
 */
export const ENHANCE_MAX_PIXELS = 1600 * 1600
/**
 * JPEG quality for an enhanced photo. A brighter, crisper photo carries more
 * detail, so at the usual 0.82 it was 10.4% bigger (9 real photos, 6 Dec); at
 * 0.80 +4.2%, about 12 KB a photo. Upload time stays as it was.
 */
export const ENHANCED_QUALITY = 0.8
/** JPEG quality for a photo that was not enhanced (the figure the app always used). */
export const PLAIN_QUALITY = 0.82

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

export function setAutoEnhance(on: boolean): void {
  current = on
  try {
    localStorage.setItem(KEY, on ? 'on' : 'off')
  } catch {
    // Private mode: it holds for this visit.
  }
  listeners.forEach((l) => l())
}

/** Whether new photos are enhanced on this device right now. */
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

/** What enhancing has done this page load. */
export interface EnhanceStats {
  done: number
  skipped: number
  errors: number
  /** True once a run went over budget: later photos are not enhanced. */
  slow: boolean
  /** The latest run: its size, and how long the pixels took to read, enhance and write back. */
  last: { width: number; height: number; ms: number; report?: EnhanceReport } | null
  maxMs: number
  problems: Record<string, number>
}

function stats(): EnhanceStats {
  const g = globalThis as { __tikshopEnhance?: EnhanceStats }
  g.__tikshopEnhance ??= { done: 0, skipped: 0, errors: 0, slow: false, last: null, maxMs: 0, problems: {} }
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

/** Photos this page load that went out enhanced, so the blur hint can judge them on its own scale. */
const enhancedBlobs = new WeakSet<Blob>()

/** Was this photo enhanced before it was encoded? */
export function wasEnhanced(blob: Blob): boolean {
  return enhancedBlobs.has(blob)
}

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now())

/**
 * Enhance what is drawn on a canvas, in place. True when the pixels were
 * changed; false, with the canvas exactly as drawn, for every other outcome.
 * Never throws. No extra canvas: one ImageData of the canvas's own size,
 * dropped on return.
 */
export function enhanceCanvas(ctx: CanvasRenderingContext2D, width: number, height: number): boolean {
  const s = stats()
  if (s.slow) {
    s.skipped++
    return false
  }
  if (width * height > ENHANCE_MAX_PIXELS || width <= 0 || height <= 0) {
    s.skipped++
    noteProblem(`size ${width}x${height}`)
    return false
  }
  // A context that cannot read pixels back (some test doubles, a locked-down
  // browser) has nothing to enhance: not a fault.
  if (typeof ctx.getImageData !== 'function' || typeof ctx.putImageData !== 'function') {
    s.skipped++
    return false
  }
  const start = now()
  try {
    const image = ctx.getImageData(0, 0, width, height)
    const report = enhance(image.data, width, height)
    if (!report.applied) {
      s.skipped++
      noteProblem(report.skipped ?? 'not applied')
      return false
    }
    ctx.putImageData(image, 0, 0)
    const ms = Math.round(now() - start)
    s.done++
    s.last = { width, height, ms, report }
    s.maxMs = Math.max(s.maxMs, ms)
    if (ms > ENHANCE_BUDGET_MS) {
      s.slow = true
      noteProblem(`slow (${ms} ms at ${width}x${height}), off for this session`)
    }
    return true
  } catch (e: unknown) {
    s.errors++
    noteProblem(`error: ${e instanceof Error ? e.message : String(e)}`)
    // putImageData is the last step and writes all or nothing, so a throw
    // anywhere leaves the canvas as it was drawn.
    return false
  }
}

/**
 * The upload JPEG of a canvas already drawn at its final size: enhanced first
 * when `enhanceIt` (and the switch is on), then encoded. The caller owns and
 * releases the canvas.
 */
export async function encodeUploadJpeg(
  canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
  opts: { enhance?: boolean; quality?: number } = {},
): Promise<Blob> {
  const wanted = opts.enhance ?? autoEnhanceOn()
  const enhanced = wanted && enhanceCanvas(ctx, canvas.width, canvas.height)
  const quality = opts.quality ?? (enhanced ? ENHANCED_QUALITY : PLAIN_QUALITY)
  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error('Failed to encode the photo as JPEG.'))),
      'image/jpeg',
      quality,
    )
  })
  if (enhanced) enhancedBlobs.add(blob)
  return blob
}
