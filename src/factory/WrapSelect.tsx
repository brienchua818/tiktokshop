import { forwardRef, type SelectHTMLAttributes } from 'react'
import Icon from '../ui/Icon'

/**
 * A native <select> whose chosen text wraps instead of being cut
 * (docs/factory-trips.md 7.2: a factory name is never cut). The select is
 * still the control (the phone's own picker, keyboard, screen readers): it
 * lies over the label, invisible, and the label shows the whole name on as
 * many lines as it needs. "Natural Fibres" and "Natural Fibres + Marble
 * Supplier" can then be told apart at 320 px.
 */
type Props = SelectHTMLAttributes<HTMLSelectElement> & {
  /** What the select shows now, in full. */
  shown: string
  /** Nothing chosen yet: the label is the placeholder colour. */
  empty?: boolean
  /** A red border (the row has an error). */
  bad?: boolean
  /** Extra classes for the outer box (width, flex). */
  boxClass?: string
  /** Background of the visible label. */
  tone?: 'sunken' | 'raised'
}

const WrapSelect = forwardRef<HTMLSelectElement, Props>(function WrapSelect(
  { shown, empty, bad, boxClass = '', tone = 'sunken', className = '', children, ...rest },
  ref,
) {
  return (
    <div className={`relative min-w-0 ${boxClass}`} data-wrap-select>
      <select
        ref={ref}
        {...rest}
        className={`peer absolute inset-0 w-full h-full opacity-0 cursor-pointer appearance-none ${className}`}
      >
        {children}
      </select>
      <div
        aria-hidden="true"
        data-wrap-select-label
        className={`pointer-events-none min-h-11 rounded-lg border px-2.5 py-2 pr-8 text-base leading-snug break-words peer-focus-visible:border-accent peer-focus:border-accent ${
          tone === 'raised' ? 'bg-raised' : 'bg-sunken'
        } ${bad ? 'border-bad-line' : 'border-line'} ${empty ? 'text-faint' : 'text-fg'}`}
      >
        {shown}
      </div>
      <Icon name="chevron-down" size={16} className="pointer-events-none absolute right-2.5 top-3.5 text-ghost" />
    </div>
  )
})

export default WrapSelect
