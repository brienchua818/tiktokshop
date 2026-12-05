// @vitest-environment happy-dom
/**
 * Studio Bulk Add's camera, review fixes (5 Dec): Done while "Starting…"
 * leaves no camera running, a double tap on Take is one photo, "Next" and the
 * count move on at the tap, and the viewfinder has one set of controls.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const h = vi.hoisted(() => ({
  resolveOpen: null as null | ((s: MediaStream) => void),
  tracks: [] as { stop: ReturnType<typeof vi.fn> }[],
  encodes: [] as ((b: Blob) => void)[],
}))
vi.mock('../capture/camera', async (orig) => ({
  ...(await orig<typeof import('../capture/camera')>()),
  openCamera: () =>
    new Promise<MediaStream>((res) => {
      h.resolveOpen = res
    }),
  waitForFrame: async () => {},
  grabSquare: () => ({ width: 1200, height: 1200 }),
  toSquareJpeg: () => new Promise<Blob>((res) => h.encodes.push(res)),
}))
import BulkCamera from './BulkCamera'

function stream() {
  const track = { stop: vi.fn() }
  h.tracks.push(track)
  return { getTracks: () => [track] } as unknown as MediaStream
}
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)) })

let root: Root
let el: HTMLElement
let onShot: ReturnType<typeof vi.fn>
const button = (text: string) =>
  [...el.querySelectorAll('button')].find((b) => b.textContent?.trim() === text) as HTMLButtonElement | undefined

beforeEach(async () => {
  h.resolveOpen = null
  h.tracks = []
  h.encodes = []
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: () => {} } })
  Object.defineProperty(HTMLMediaElement.prototype, 'srcObject', { configurable: true, get: () => null, set: () => {} })
  HTMLMediaElement.prototype.play = vi.fn(async () => {})
  el = document.createElement('div')
  document.body.appendChild(el)
  root = createRoot(el)
  onShot = vi.fn(async () => {})
  await act(async () =>
    root.render(
      <BulkCamera
        onShot={onShot as never}
        onChoose={() => {}}
        onFallback={() => {}}
        count={0}
        thumbs={[]}
        identifierAt={(i) => `BRI${5 + i}`}
        disabled={false}
      />,
    ),
  )
})
afterEach(async () => {
  await act(async () => root.unmount())
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

async function openLive() {
  await act(async () => button('Take photo')!.click())
  await act(async () => h.resolveOpen!(stream()))
  const video = el.querySelector('video')!
  Object.defineProperty(video, 'videoWidth', { value: 640, configurable: true })
  Object.defineProperty(video, 'videoHeight', { value: 480, configurable: true })
  await flush()
  await flush()
  expect(button('Take')!.disabled).toBe(false)
}

describe('BulkCamera', () => {
  it('Done while the camera is starting: the stream that arrives later is stopped', async () => {
    await act(async () => button('Take photo')!.click())
    expect(el.textContent).toContain('Starting')
    await act(async () => button('Done')!.click())
    expect(el.querySelector('[data-testid="bulk-viewfinder"]')).toBeNull()
    await act(async () => h.resolveOpen!(stream()))
    await flush()
    expect(h.tracks[0]!.stop).toHaveBeenCalledTimes(1)
  })

  it('a double tap on Take is one photo; a second tap later is another', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(50_000)
    await openLive()
    const take = button('Take')!
    await act(async () => { take.click(); take.click() })
    expect(el.textContent).toContain('1 in batch')
    now.mockReturnValue(50_450)
    await act(async () => take.click())
    expect(el.textContent).toContain('2 in batch')
    // Encodes run one after another: finish each as it starts.
    for (let i = 0; i < 2; i++) {
      await act(async () => h.encodes[i]!(new Blob([String(i)])))
      await flush()
    }
    expect(h.encodes).toHaveLength(2)
    expect(onShot).toHaveBeenCalledTimes(2)
  })

  it('"Next" and the count move on at the tap, before the photo is encoded', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(80_000)
    await openLive()
    expect(el.textContent).toContain('BRI5')
    await act(async () => button('Take')!.click())
    now.mockReturnValue(81_000)
    await act(async () => button('Take')!.click())
    // Neither encode has finished, so no onShot yet; the pills already moved.
    expect(onShot).not.toHaveBeenCalled()
    expect(el.textContent).toContain('2 in batch')
    expect(el.textContent).toContain('BRI7')
  })

  it('one set of controls while open, and the square is capped by height', async () => {
    await openLive()
    expect(button('Close camera')).toBeUndefined()
    expect(button('Take photo')).toBeUndefined()
    expect(button('Done')).toBeDefined()
    expect(el.querySelector('[data-testid="bulk-viewfinder"] .bulk-camera-square')).not.toBeNull()
    await act(async () => button('Done')!.click())
    expect(button('Take photo')).toBeDefined()
    expect(h.tracks[0]!.stop).toHaveBeenCalled()
  })
})
