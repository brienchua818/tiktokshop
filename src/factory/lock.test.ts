import { describe, it, expect } from 'vitest'
import { chipView, cleanLetter, letterErrors, letterSummary, reasonText, sourceText } from './lock'

/**
 * Factory trips (docs/factory-trips.md 7.2 item 4): the chip's four states,
 * the conflict badge, the words for Unassigned, and the trip editor's checks.
 */
describe('chipView', () => {
  it('locked: the name alone, solid', () => {
    expect(chipView({ factory: 'Arawali', factory_id: 'F003', lock: 'locked', factory_via: 'lock' })).toEqual({ kind: 'locked', label: 'Arawali', badge: '' })
  })
  it('manual: "· by hand"', () => {
    expect(chipView({ factory: 'Arawali', factory_id: 'F003', lock: 'manual' })?.label).toBe('Arawali · by hand')
  })
  it('provisional: unlocked with a letter on the active trip, or pinned and resolving', () => {
    expect(chipView({ factory: 'Arawali', factory_id: 'F003', lock: 'unlocked', factory_via: 'provisional' })).toEqual({
      kind: 'provisional', label: 'Arawali · not locked yet', badge: '',
    })
    expect(chipView({ factory: 'Samarth', factory_id: 'F002', state: 'pinned', via: 'pinned' })?.kind).toBe('provisional')
  })
  it('Unassigned, whatever the state', () => {
    expect(chipView({ factory: 'Unassigned', factory_id: '', lock: 'unlocked' })?.kind).toBe('unassigned')
    expect(chipView({ factory: 'Unassigned', factory_id: '', state: 'pinned' })?.label).toBe('Unassigned')
  })
  it('a conflict adds the title letter as a badge; a sheet clash says "Sheet?"', () => {
    const c = { letter: 'B', says_factory_id: 'F002', says_factory: 'Samarth' }
    expect(chipView({ factory: 'Malani', factory_id: 'F001', lock: 'locked', conflict: c })?.badge).toBe('(B)?')
    expect(chipView({ factory: 'Malani', factory_id: 'F001', lock: 'locked', conflict: { ...c, letter: '', source: 'sheet_edit' } })?.badge).toBe('Sheet?')
  })
  it('an older backend (no lock field) shows the name as before; no factory at all draws nothing', () => {
    expect(chipView({ factory: 'Malani', factory_via: 'prefix' })).toEqual({ kind: 'legacy', label: 'Malani', badge: '' })
    expect(chipView({ factory: 'Unassigned', factory_via: '' })?.kind).toBe('unassigned')
    expect(chipView({})).toBeNull()
    expect(chipView(null)).toBeNull()
  })
})

describe('reasonText', () => {
  it('says why, in words', () => {
    expect(reasonText('no_letter')).toMatch(/does not start with a letter/)
    expect(reasonText('no_active_trip')).toMatch(/No trip is active/)
    expect(reasonText('letter_not_in_trip:Q@China Dec 2026')).toBe("(Q) is not one of China Dec 2026's letters. Add it to that trip, or change the factory by hand.")
    expect(reasonText('')).toBe('')
  })
})

describe('the trip editor', () => {
  const factories = [
    { factory_id: 'F001', name: 'Malani', active: true },
    { factory_id: 'F004', name: 'Retired Co', active: false },
  ]
  it('letters are 1-4 A-Z, upper-cased, brackets dropped', () => {
    expect(cleanLetter('(aa)')).toBe('AA')
    expect(cleanLetter(' o a ')).toBe('OA')
    expect(cleanLetter('abcdef')).toBe('ABCD')
  })
  it('marks a bad letter, a letter twice, no factory, and an inactive factory new to the trip', () => {
    const errs = letterErrors(
      [
        { key: 'a', letter: 'A', factory_id: 'F001' },
        { key: 'b', letter: 'a', factory_id: 'F001' },
        { key: 'c', letter: 'B1', factory_id: 'F001' },
        { key: 'd', letter: 'C', factory_id: '' },
        { key: 'e', letter: 'D', factory_id: 'F004' },
        { key: 'f', letter: 'E', factory_id: 'F004' },
      ],
      factories,
      [{ letter: 'E', factory_id: 'F004' }],
    )
    expect(errs).toEqual({ b: 'A is there twice', c: '1 to 4 letters, A to Z', d: 'Choose a factory', e: 'Retired Co is inactive' })
  })
  it('summarises a trip as "A Malani · B Samarth"', () => {
    expect(letterSummary({ letters: [{ letter: 'A', factory: 'Malani', factory_id: 'F001', active: true }, { letter: 'B', factory: 'Samarth', factory_id: 'F002', active: true }] })).toBe('A Malani · B Samarth')
    expect(letterSummary({ letters: [] })).toBe('No letters yet')
  })
  it('names every ledger source', () => {
    expect(sourceText('manual')).toBe('set by hand')
    expect(sourceText('export')).toBe('locked on Export by factory')
  })
})
