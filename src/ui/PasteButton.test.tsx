// @vitest-environment happy-dom
/**
 * The Paste button (Brien, 9 Dec: "on mobile, I am not able to long press and
 * paste into this field"). One tap reads the clipboard into the box; a
 * refusal, an empty clipboard or a browser with no clipboard reading is said
 * in words, never thrown, and the button is a 44px target that keeps the
 * box's keyboard up.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import PasteButton, { listingIdFrom, PASTE_DENIED, PASTE_EMPTY, PASTE_UNSUPPORTED } from './PasteButton'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root
const realClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard')

function setClipboard(value: unknown) {
  Object.defineProperty(navigator, 'clipboard', { value, configurable: true })
}

beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  if (realClipboard) Object.defineProperty(navigator, 'clipboard', realClipboard)
  else delete (navigator as { clipboard?: unknown }).clipboard
})

async function tap(onPaste = vi.fn(), onError = vi.fn(), label?: string) {
  act(() => root.render(<PasteButton onPaste={onPaste} onError={onError} label={label} />))
  const button = host.querySelector('button')!
  await act(async () => {
    button.click()
    await new Promise((r) => setTimeout(r, 0))
  })
  return { onPaste, onError, button }
}

describe('PasteButton', () => {
  it('reads the clipboard and hands the text over', async () => {
    const readText = vi.fn().mockResolvedValue('1734906684322056174')
    setClipboard({ readText })
    const { onPaste, onError } = await tap()
    expect(readText).toHaveBeenCalledTimes(1)
    expect(onPaste).toHaveBeenCalledWith('1734906684322056174')
    expect(onError).not.toHaveBeenCalled()
  })

  it('says so in words when the phone refuses', async () => {
    setClipboard({ readText: vi.fn().mockRejectedValue(new DOMException('denied', 'NotAllowedError')) })
    const { onPaste, onError, button } = await tap()
    expect(onPaste).not.toHaveBeenCalled()
    expect(onError).toHaveBeenCalledWith(PASTE_DENIED)
    // Not stuck busy: it can be tapped again.
    expect(button.disabled).toBe(false)
  })

  it('says when the clipboard is empty', async () => {
    setClipboard({ readText: vi.fn().mockResolvedValue('   ') })
    const { onPaste, onError } = await tap()
    expect(onPaste).not.toHaveBeenCalled()
    expect(onError).toHaveBeenCalledWith(PASTE_EMPTY)
  })

  it('points to the long press when the browser cannot read the clipboard', async () => {
    setClipboard(undefined)
    const { onPaste, onError } = await tap()
    expect(onPaste).not.toHaveBeenCalled()
    expect(onError).toHaveBeenCalledWith(PASTE_UNSUPPORTED)
  })

  it('is a named 44px button that does not take focus from the box', async () => {
    setClipboard({ readText: vi.fn().mockResolvedValue('x') })
    const { button } = await tap(vi.fn(), vi.fn(), 'Paste a listing ID')
    expect(button.getAttribute('type')).toBe('button')
    expect(button.getAttribute('aria-label')).toBe('Paste a listing ID')
    expect(button.textContent).toContain('Paste')
    expect(button.className).toMatch(/\bmin-h-11\b/)
    expect(button.className).toMatch(/\bmin-w-11\b/)
    const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
    button.dispatchEvent(down)
    expect(down.defaultPrevented).toBe(true)
  })
})

describe('listingIdFrom', () => {
  it('keeps a bare ID', () => expect(listingIdFrom(' 1734906684322056174 \n')).toBe('1734906684322056174'))
  it('takes the ID out of a product link', () =>
    expect(listingIdFrom('https://shop.tiktok.com/view/product/1734906684322056174?region=SG&locale=en')).toBe(
      '1734906684322056174',
    ))
  it('leaves text with no ID for the box to explain', () => expect(listingIdFrom(' abc ')).toBe('abc'))
})
