// @vitest-environment happy-dom
/**
 * Removing a listing from the Live Listing list, and putting it back.
 *
 * Brien, 29 Nov: "allow us to clean it up by removing … the live listings
 * list". Off the list only: the product stays on TikTok.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act } from 'react'
import { createRoot } from 'react-dom/client'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const { hideListing } = vi.hoisted(() => ({ hideListing: vi.fn() }))
vi.mock('../lib/api', async (orig) => {
  const real = await orig<typeof import('../lib/api')>()
  return {
    ...real,
    api: {
      ...real.api,
      listings: vi.fn(async () => [
        { listing_id: '1001', shop_id: 'HZ', product_name: 'Bar stools', supplier: '', created_at: '' },
        { listing_id: '1002', shop_id: 'HZ', product_name: 'Old stream', supplier: '', created_at: '', hidden_at: '2026-11-29T01:00:00Z', hidden_by: 'Judy' },
      ]),
      listingNames: vi.fn(async () => ({ names: [] })),
      hideListing,
    },
  }
})
vi.mock('./ListingDetail', () => ({ default: () => <div>DETAIL</div> }))

import LiveListing from './LiveListing'

const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)) })

async function render() {
  const el = document.createElement('div')
  document.body.appendChild(el)
  await act(async () => {
    createRoot(el).render(<LiveListing shop={{ shop_id: 'HZ', brand: 'HOUZE', authorised: true } as never} onQueueChange={() => {}} />)
  })
  await flush()
  return el
}

function button(el: HTMLElement, text: string | RegExp) {
  const b = [...el.querySelectorAll('button')].find((x) =>
    typeof text === 'string' ? x.textContent?.trim() === text || x.getAttribute('aria-label') === text : text.test(x.getAttribute('aria-label') || x.textContent || ''))
  if (!b) throw new Error('no button ' + text)
  return b
}

describe('removing listings from the list', () => {
  beforeEach(() => { document.body.innerHTML = ''; hideListing.mockReset() })

  it('lists only the shown ones, with removed ones folded away', async () => {
    const el = await render()
    expect(el.textContent).toContain('Bar stools')
    expect(el.textContent).not.toContain('Old stream')
    expect(el.textContent).toContain('Removed (1)')
    await act(async () => button(el, 'Removed (1)').click())
    expect(el.textContent).toContain('Old stream')
    expect(el.textContent).toContain('Removed by Judy')
  })

  it('asks first, says it stays on TikTok, then removes it', async () => {
    hideListing.mockResolvedValue({ listing_id: '1001', hidden_at: '2026-11-29T02:00:00Z', hidden_by: 'Brien' })
    const el = await render()
    await act(async () => button(el, /Remove Bar stools from this list/).click())
    expect(document.body.textContent).toContain('stays on TikTok')
    expect(hideListing).not.toHaveBeenCalled()
    await act(async () => button(document.body, 'Remove').click())
    await flush()
    expect(hideListing).toHaveBeenCalledWith('1001', true)
    expect(el.textContent).toContain('Removed (2)')
    expect(el.textContent).not.toContain('Remove from this list?')
  })

  it('"Keep it" changes nothing', async () => {
    const el = await render()
    await act(async () => button(el, /Remove Bar stools from this list/).click())
    await act(async () => button(document.body, 'Keep it').click())
    expect(hideListing).not.toHaveBeenCalled()
    expect(el.textContent).toContain('Bar stools')
  })

  it('puts one back', async () => {
    hideListing.mockResolvedValue({ listing_id: '1002', hidden_at: '', hidden_by: '' })
    const el = await render()
    await act(async () => button(el, 'Removed (1)').click())
    await act(async () => button(el, 'Put back').click())
    await flush()
    expect(hideListing).toHaveBeenCalledWith('1002', false)
    expect(el.textContent).not.toContain('Removed (')
    expect(el.textContent).toContain('Old stream')
  })

  it('an older backend gets a plain message, and the listing stays', async () => {
    hideListing.mockRejectedValue(new Error('Unknown action: hideListing'))
    const el = await render()
    await act(async () => button(el, /Remove Bar stools from this list/).click())
    await act(async () => button(document.body, 'Remove').click())
    await flush()
    // In the sheet, where the tap was, not at the top of the page.
    const sheet = document.body.querySelector('[role=dialog]')
    expect(sheet?.textContent).toContain('needs the updated backend')
    expect(el.textContent).toContain('Bar stools')
  })

  it('a failed put back says so under that listing', async () => {
    hideListing.mockRejectedValue(new Error('No connection'))
    const el = await render()
    await act(async () => button(el, 'Removed (1)').click())
    await act(async () => button(el, 'Put back').click())
    await flush()
    const row = [...el.querySelectorAll('li')].find((li) => li.textContent?.includes('Old stream'))
    expect(row?.querySelector('[role=alert]')?.textContent).toContain('No connection')
    expect(row?.textContent).toContain('Put back') // still removed
  })
})

describe('copying the TikTok ID', () => {
  beforeEach(() => { document.body.innerHTML = '' })

  it('copies the ID, says Copied, and does not open the listing', async () => {
    const writeText = vi.fn(async () => {})
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    const el = await render()
    await act(async () => button(el, /Copy TikTok ID 1001/).click())
    await flush()
    expect(writeText).toHaveBeenCalledWith('1001')
    expect(button(el, /Copied TikTok ID 1001/).textContent).toBe('Copied')
    expect(el.textContent).not.toContain('DETAIL')
  })

  it('a tap anywhere else on the card still opens the listing', async () => {
    const el = await render()
    const id = [...el.querySelectorAll('p')].find((p) => p.textContent?.includes('1001'))!
    await act(async () => id.click())
    expect(el.textContent).toContain('DETAIL')
  })
})

