// @vitest-environment happy-dom
/** The cost box says why a cost is refused, and remembers that the backend takes one (29 Nov). */
import { describe, it, expect, beforeEach } from 'vitest'
import { act, useState } from 'react'
import { createRoot } from 'react-dom/client'
import CostField, { useCostSupported } from './CostField'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function Box() {
  const [cost, setCost] = useState('')
  return <CostField cost={cost} onCost={setCost} currency="SGD" onCurrency={() => {}} />
}
function Flag({ read }: { read: boolean | undefined }) {
  return <p>{useCostSupported(read) ? 'yes' : 'no'}</p>
}
async function mount(node: React.ReactNode) {
  const el = document.createElement('div')
  document.body.appendChild(el)
  const root = createRoot(el)
  await act(async () => root.render(node))
  return { el, root }
}
function type(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

describe('CostField', () => {
  beforeEach(() => { document.body.innerHTML = ''; localStorage.clear() })

  it('says why a cost is refused, under the box', async () => {
    const { el } = await mount(<Box />)
    const input = el.querySelector('input')!
    await act(async () => type(input, '1.234'))
    expect(el.querySelector('[role=alert]')?.textContent).toMatch(/two decimal places/)
    await act(async () => type(input, '4.50'))
    expect(el.querySelector('[role=alert]')).toBeNull()
  })

  it('reads one decimal comma as a point, and refuses a thousands separator visibly', async () => {
    const { el } = await mount(<Box />)
    const input = el.querySelector('input')!
    await act(async () => type(input, '4,50'))
    expect(input.value).toBe('4.50')
    await act(async () => type(input, '1,500'))
    expect(input.value).toBe('1,500')
    expect(el.querySelector('[role=alert]')?.textContent).toMatch(/no commas/)
  })
})

describe('useCostSupported', () => {
  beforeEach(() => { document.body.innerHTML = ''; localStorage.clear() })

  it('is off until a read says so, then remembered for the next visit', async () => {
    const a = await mount(<Flag read={undefined} />)
    expect(a.el.textContent).toBe('no')
    await act(async () => a.root.render(<Flag read={true} />))
    expect(a.el.textContent).toBe('yes')
    const b = await mount(<Flag read={undefined} />)
    expect(b.el.textContent).toBe('yes')
  })

  it('a read from an older backend clears it', async () => {
    localStorage.setItem('tikshop:cost-supported', '1')
    const a = await mount(<Flag read={false} />)
    expect(a.el.textContent).toBe('no')
    const b = await mount(<Flag read={undefined} />)
    expect(b.el.textContent).toBe('no')
  })
})
