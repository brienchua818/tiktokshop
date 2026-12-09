// @vitest-environment happy-dom
/**
 * More → Factories & trips (docs/factory-trips.md 7.2): the active trip, the
 * trips list, the Factory list, conflicts, the trip letter editor, the Set
 * active sheet and the migration. Admins change things; listers only read.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { AdminContext } from '../lib/admin'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const h = vi.hoisted(() => {
  const letters = (pairs: [string, string, string][]) => pairs.map(([letter, factory_id, factory]) => ({ letter, factory_id, factory, active: true }))
  const data = () => ({
    source: 'truth', migrated: true, sheet_url: 'https://sheet', migration_trip: 'India Dec 2026',
    view: { fingerprint_ok: true, last_written: '2026-12-09T10:00:00.000Z' },
    active_trip_id: 'T001',
    factories: [
      { factory_id: 'F001', name: 'Malani', pickup: 'Malani Jodhpur', address: '', contact: '', phone: '', active: true, notes: '', locked_count: 12 },
      { factory_id: 'F002', name: 'Samarth', pickup: '', address: '', contact: '', phone: '', active: true, notes: '', locked_count: 4 },
      { factory_id: 'F004', name: 'Retired Co', pickup: '', address: '', contact: '', phone: '', active: false, notes: '', locked_count: 0 },
    ],
    trips: [
      { trip_id: 'T001', name: 'India Dec 2026', status: 'Active', activated_at: '2026-12-01T02:00:00.000Z', activated_by: 'Brien', closed_at: '', notes: '', version: 'v-india', locked_count: 16, pinned_count: 1, letters: letters([['A', 'F001', 'Malani'], ['B', 'F002', 'Samarth']]) },
      { trip_id: 'T002', name: 'China Dec 2026', status: 'Draft', activated_at: '', activated_by: '', closed_at: '', notes: '', version: 'v-china', locked_count: 0, pinned_count: 0, letters: letters([['A', 'F002', 'Samarth']]) },
    ],
    conflicts: [
      { listing_id: '7000000000000000001', title: '(B) INDIA Live Stream', factory_id: 'F001', factory: 'Malani', trip: 'India Dec 2026', letter: 'A', says_factory_id: 'F002', says_factory: 'Samarth', says_letter: 'B', source: 'title' },
    ],
  })
  return {
    data,
    api: {
      factoryTrips: vi.fn(async () => data() as unknown),
      saveTrip: vi.fn(async (t: { name: string }) => ({ trip_id: 'T002', name: t.name, status: 'Draft', version: 'v2' })),
      saveFactory: vi.fn(async (f: Record<string, unknown>) => ({ factory_id: 'F005', name: f.name, pickup: '', address: '', contact: '', phone: '', active: true, notes: '' })),
      activateTrip: vi.fn(async (q: { dry_run: boolean }) => ({
        dry_run: q.dry_run, trip_id: 'T002', trip: 'China Dec 2026', old_trip_id: 'T001', old_trip: 'India Dec 2026',
        letters: [{ letter: 'A', factory_id: 'F002', factory: 'Samarth' }], locked: 16, pinned_to_old: 1, unlocked_with_letter: 3,
        locked_first: q.dry_run ? undefined : 3,
      })),
      migrateFactoryTrips: vi.fn(async (dry: boolean) => ({
        dry_run: dry, ok: true, factories_created: ['Malani', 'Samarth'], factories_reused: [], trip_id: 'T001', trip_created: true,
        letters_added: ['A Malani', 'B Samarth'], letters_conflicting: [], activated: true, active_other: '', locks_added: 40,
        pins_added: 2, already_locked: 0, no_letter: 5, candidates: 47, verify_mismatches: [] as { listing_id: string; lock: string; old_reader: string }[],
      })),
      rebuildFactoriesView: vi.fn(async () => ({ rows: 18, imported: [], fingerprint: 'x' })),
      resolveSheetLetter: vi.fn(async (q: { letter: string; decision: string }) => ({ applied: q.decision === 'apply', said: `${q.letter} on India Dec 2026: Samarth -> Arawali` })),
      listingFactories: vi.fn(async () => ({ source: 'truth', listings: [] })),
    },
  }
})

vi.mock('../lib/api', async (orig) => {
  const real = await orig<typeof import('../lib/api')>()
  return { ...real, api: { ...real.api, ...h.api } }
})

import FactoryTrips from './FactoryTrips'

async function render(admin = true) {
  const el = document.createElement('div')
  document.body.appendChild(el)
  await act(async () => {
    createRoot(el).render(
      <MemoryRouter>
        <AdminContext.Provider value={admin}>
          <FactoryTrips me={{ email: 'b@x', name: 'Brien', picture: null, admin }} />
        </AdminContext.Provider>
      </MemoryRouter>,
    )
  })
  await flush()
  return el
}
const flush = () => act(async () => { for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0)) })
const button = (root: ParentNode, re: RegExp) =>
  [...root.querySelectorAll('button')].find((b) => re.test((b.getAttribute('aria-label') || b.textContent || '').trim())) as HTMLButtonElement
const click = async (b: HTMLElement) => { await act(async () => { b.click() }); await flush() }
function type(input: HTMLInputElement | HTMLSelectElement, value: string) {
  const proto = input instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype
  Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(input, value)
  input.dispatchEvent(new Event(input instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }))
}

beforeEach(() => {
  document.body.innerHTML = ''
  Object.values(h.api).forEach((f) => f.mockClear())
  h.api.factoryTrips.mockImplementation(async () => h.data() as unknown)
})

describe('Factories & trips', () => {
  it('shows the active trip first, its letters, the trips Active then Draft, the Factory list and the conflicts', async () => {
    const el = await render()
    const card = el.querySelector('[aria-label="Active trip"]')!
    expect(card.textContent).toContain('India Dec 2026')
    expect(card.textContent).toContain('2 letters · 16 listings locked · 1 waiting for a letter')
    expect(card.textContent).toMatch(/Active since .*2026.* by Brien/)
    expect([...el.querySelectorAll('[data-trip]')].map((t) => t.getAttribute('data-trip'))).toEqual(['Active', 'Draft'])
    expect(el.querySelector('[data-trip="Draft"]')!.textContent).toContain('A Samarth')
    expect(el.querySelector('[aria-label="Factory list"]')!.textContent).toMatch(/Retired Co.*Inactive/)
    expect(button(el, /^Conflicts \(1\)/)).toBeTruthy()
    await click(button(el, /^Conflicts \(1\)/))
    expect(el.querySelector('[data-conflict-row]')!.textContent).toContain('title says (B) = Samarth')
  })

  it('Unassigned listings are listed; "Add D to China" opens that trip with a D row, its factory next', async () => {
    h.api.factoryTrips.mockImplementation(async () => ({ ...h.data(), waiting: [
      { listing_id: '7000000000000000009', title: '(D) CHINA Live Stream vase', letter: 'D', trip_id: 'T002', trip: 'China Dec 2026', pinned_at: '', reason: 'letter_not_in_trip:D@China Dec 2026' },
    ] }) as unknown)
    const el = await render()
    await click(button(el, /^Unassigned \(1\)/))
    const row = el.querySelector('[data-waiting-row]')!
    expect(row.textContent).toContain('(D) is not a letter of China Dec 2026')
    await click(button(row, /^Add D to China Dec 2026$/))
    const editor = document.querySelector('[data-trip-editor]')!
    const rows = [...editor.querySelectorAll('[data-letter-row]')]
    expect(rows.map((r) => (r.querySelector('input') as HTMLInputElement).value)).toEqual(['A', 'D'])
    expect(document.activeElement).toBe(rows[1]!.querySelector('select'))
  })

  it('a listing looked up by id opens its factory sheet; with no other trip, the card offers New trip', async () => {
    h.api.factoryTrips.mockImplementation(async () => ({ ...h.data(), trips: [h.data().trips[0]] }) as unknown)
    const el = await render()
    expect(button(el, /^Switch trip$/)).toBeUndefined()
    await click(button(el.querySelector('[aria-label="Active trip"]')!, /^New trip$/))
    expect(document.querySelector('[data-trip-editor]')).toBeTruthy()
    await click(button(document.body, /^Close$/))
    await act(async () => { type(el.querySelector('#listing-lookup') as HTMLInputElement, ' 7000000000000000042 ') })
    await click(button(el, /^Show$/))
    expect(h.api.listingFactories).toHaveBeenCalledWith({ listing_ids: ['7000000000000000042'] })
  })

  it('listers read it all and get no buttons that change anything', async () => {
    const el = await render(false)
    for (const re of [/^New trip$/, /^Edit letters$/, /^Switch trip$/, /^Set active$/, /^Add factory$/, /^Rebuild sheet view$/]) {
      expect(button(el, re), String(re)).toBeUndefined()
    }
    expect(el.textContent).toContain('India Dec 2026')
  })

  it('the trip editor refuses a letter twice, then saves the map with the version it loaded', async () => {
    const el = await render()
    await click(button(el, /^Edit letters$/))
    const editor = document.querySelector('[data-trip-editor]')!
    expect(editor.querySelectorAll('[data-letter-row]').length).toBe(2)
    await click(button(editor, /^Add letter$/))
    const rows = editor.querySelectorAll('[data-letter-row]')
    await act(async () => { type(rows[2]!.querySelector('input')!, '(a)') })
    await act(async () => { type(rows[2]!.querySelector('select')!, 'F002') })
    await click(button(editor, /^Save$/))
    expect(editor.textContent).toContain('A is there twice')
    expect(h.api.saveTrip).not.toHaveBeenCalled()
    await act(async () => { type(rows[2]!.querySelector('input')!, 'aa') })
    await click(button(editor, /^Save$/))
    expect(h.api.saveTrip).toHaveBeenCalledWith({
      trip_id: 'T001', name: 'India Dec 2026', expect_version: 'v-india',
      letters: [{ letter: 'A', factory_id: 'F001' }, { letter: 'B', factory_id: 'F002' }, { letter: 'AA', factory_id: 'F002' }],
    })
  })

  it('a new trip: copy letters from another, add a factory without leaving, save and set active', async () => {
    const el = await render()
    await click(button(el, /^New trip$/))
    const editor = document.querySelector('[data-trip-editor]')!
    await act(async () => { type(editor.querySelector('#trip-name') as HTMLInputElement, 'China Dec 2026 B') })
    await act(async () => { type(editor.querySelector('select[aria-label="Copy letters from another trip"]') as HTMLSelectElement, 'T001') })
    expect(editor.querySelectorAll('[data-letter-row]').length).toBe(2)
    const second = editor.querySelectorAll('[data-letter-row]')[1]!
    await act(async () => { type(second.querySelector('select')!, '__new') })
    await act(async () => { type(second.querySelector('input[aria-label="New factory name"]') as HTMLInputElement, 'Jade Kiln') })
    await click(button(second, /^Add$/))
    expect(h.api.saveFactory).toHaveBeenCalledWith({ name: 'Jade Kiln' })
    await click(button(editor, /^Save and set active$/))
    expect(h.api.saveTrip.mock.calls[0]![0]).toMatchObject({ name: 'China Dec 2026 B', letters: [{ letter: 'A', factory_id: 'F001' }, { letter: 'B', factory_id: 'F005' }] })
    // Straight on to the Set active sheet, with the backend's figures.
    expect(document.querySelector('[data-set-active]')).toBeTruthy()
    expect(h.api.activateTrip).toHaveBeenCalledWith(expect.objectContaining({ dry_run: true }))
  })

  it('Set active: the figures in words, "lock them to India first" on, then one switch', async () => {
    const el = await render()
    await click(button(el, /^Set active$/))
    const sheet = document.querySelector('[data-set-active]')!
    expect(h.api.activateTrip).toHaveBeenCalledWith({ trip_id: 'T002', expect_active_trip_id: 'T001', lock_previous: true, dry_run: true })
    expect(sheet.textContent).toContain('16 listings already locked keep their factory')
    expect(sheet.textContent).toContain('1 listing waiting for a letter keeps using India Dec 2026\u2019s letters')
    expect(sheet.textContent).toContain('3 listings have a letter but no lock yet')
    const sw = sheet.querySelector('[role="switch"]')!
    expect(sw.getAttribute('aria-checked')).toBe('true')
    expect(sw.textContent).toContain('Lock them to India Dec 2026 first')
    await click(button(sheet, /^Set China Dec 2026 active$/))
    expect(h.api.activateTrip).toHaveBeenLastCalledWith({ trip_id: 'T002', expect_active_trip_id: 'T001', lock_previous: true, dry_run: false })
    expect(el.textContent).toContain('China Dec 2026 is active. 3 listing(s) were locked to India Dec 2026 first.')
  })

  it('before migration: a dry run first, then "Write it"', async () => {
    h.api.factoryTrips.mockImplementation(async () => ({ ...h.data(), migrated: false, source: 'legacy', trips: [], factories: [], conflicts: [], active_trip_id: '' }) as unknown)
    const el = await render()
    await click(button(el, /^Migrate India Dec 2026$/))
    expect(h.api.migrateFactoryTrips).toHaveBeenLastCalledWith(true)
    expect(el.querySelector('[data-migration-plan]')!.textContent).toContain('40 listings locked, 2 waiting for a letter, 5 without a letter')
    await click(button(el, /^Write it$/))
    expect(h.api.migrateFactoryTrips).toHaveBeenLastCalledWith(false)
    expect(el.textContent).toContain('Migrated: 40 listings locked to their factories.')
  })

  it('tabs that exist but cannot be read: the reason is shown, and Migrate is NOT offered (it would be refused)', async () => {
    h.api.factoryTrips.mockImplementation(async () => ({ ...h.data(), migrated: false, unreadable: true, state: 'unreadable', source: 'legacy',
      why: 'the Trips tab has no Status column', trips: [], factories: [], conflicts: [], active_trip_id: '' }) as unknown)
    const el = await render()
    expect(el.querySelector('[data-trips-unreadable]')!.textContent).toContain('the Trips tab has no Status column')
    expect(button(el, /^Migrate /)).toBeUndefined()
  })

  it('a letter changed on the Factories sheet waits under Conflicts; Apply sends it, never applied by itself', async () => {
    h.api.factoryTrips.mockImplementation(async () => ({ ...h.data(), sheet_letters: [
      { trip_id: 'T001', trip: 'India Dec 2026', letter: 'B', from_factory_id: 'F002', from_factory: 'Samarth', to_factory: 'Arawali', remove: false, seen_at: '' },
    ] }) as unknown)
    const el = await render()
    await click(button(el, /^Conflicts \(2\)/))
    const row = el.querySelector('[data-sheet-letter-row]')!
    expect(row.textContent).toContain('Sheet changed letter B on India Dec 2026')
    expect(row.textContent).toContain('the sheet says Arawali')
    await click(button(row, /^Apply: B = Arawali$/))
    expect(h.api.resolveSheetLetter).toHaveBeenCalledWith({ trip_id: 'T001', letter: 'B', decision: 'apply' })
    expect(el.textContent).toContain('Applied: B on India Dec 2026')
  })

  it('a NEW letter held back from the sheet (a closed trip has it) says so; Add sends apply', async () => {
    h.api.factoryTrips.mockImplementation(async () => ({ ...h.data(), sheet_letters: [
      { trip_id: 'T001', trip: 'India Dec 2026', letter: 'G', from_factory_id: '', from_factory: '', to_factory: 'Arawali', remove: false,
        added: true, seen_on: 'China Nov 2026', seen_at: '' },
    ] }) as unknown)
    const el = await render()
    await click(button(el, /^Conflicts \(2\)/))
    const row = el.querySelector('[data-sheet-letter-row]')!
    expect(row.textContent).toContain('Sheet added letter G on India Dec 2026')
    expect(row.textContent).toContain('as on China Nov 2026')
    expect(button(row, /^Don't add G$/)).toBeDefined()
    await click(button(row, /^Add G = Arawali$/))
    expect(h.api.resolveSheetLetter).toHaveBeenCalledWith({ trip_id: 'T001', letter: 'G', decision: 'apply' })
  })

  it('letter editor: three blank rows on a new trip, the keyboard moves on by itself, blank rows are never marked wrong', async () => {
    const el = await render()
    await click(button(el, /^New trip$/))
    const editor = document.querySelector('[data-trip-editor]')!
    const rows = () => [...editor.querySelectorAll('[data-letter-row]')]
    expect(rows().length).toBe(3)
    const letter = rows()[0]!.querySelector('input')!
    expect(letter.getAttribute('placeholder')).not.toBe('A')
    expect(letter.getAttribute('maxlength')).toBe('4')
    expect(letter.getAttribute('enterkeyhint')).toBe('next')
    // Enter on a letter goes to that row's factory.
    await act(async () => { letter.focus(); letter.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) })
    expect(document.activeElement).toBe(rows()[0]!.querySelector('select'))
    // Add letter puts the cursor in the new row's letter box.
    await click(button(editor, /^Add letter$/))
    expect(document.activeElement).toBe(rows()[3]!.querySelector('input'))
    // "+ New factory…" puts it in the name box.
    await act(async () => { type(rows()[1]!.querySelector('select')!, '__new') })
    await flush()
    expect(document.activeElement).toBe(rows()[1]!.querySelector('input[aria-label="New factory name"]'))
    // One row filled, three blank: Save shows no error on the blank ones.
    await act(async () => { type(editor.querySelector('#trip-name') as HTMLInputElement, 'China Dec 2026 C') })
    await act(async () => { type(rows()[0]!.querySelector('input')!, 'A') })
    await act(async () => { type(rows()[0]!.querySelector('select')!, 'F001') })
    await click(button(editor, /^Save$/))
    expect(editor.textContent).not.toContain('1 to 4 letters')
    expect(h.api.saveTrip.mock.calls[0]![0]).toMatchObject({ name: 'China Dec 2026 C', letters: [{ letter: 'A', factory_id: 'F001' }] })
  })

  it('China active, India Closed, no Draft: the card offers New trip, never Switch trip to India; Closed trips only Reopen…', async () => {
    const d = h.data()
    h.api.factoryTrips.mockImplementation(async () => ({ ...d, active_trip_id: 'T002', trips: [
      { ...d.trips[0], status: 'Closed', closed_at: '2026-12-11T02:00:00.000Z' }, { ...d.trips[1], status: 'Active' },
    ] }) as unknown)
    const el = await render()
    const card = el.querySelector('[aria-label="Active trip"]')!
    expect(card.textContent).toContain('China Dec 2026')
    expect(button(card, /^Switch trip$/)).toBeUndefined()
    expect(button(card, /^New trip$/)).toBeTruthy()
    const closed = el.querySelector('[data-trip="Closed"]')!
    expect(button(closed, /^Set active$/)).toBeUndefined()
    await click(button(closed, /^Reopen…$/))
    expect(document.querySelector('[data-reopen-warning]')!.textContent).toContain('India Dec 2026 is closed')
  })

  it('copy letters: never on the active trip; over typed rows it asks first, and Undo brings them back', async () => {
    const el = await render()
    await click(button(el, /^Edit letters$/))
    expect(document.querySelector('select[aria-label="Copy letters from another trip"]')).toBeNull()
    await click(button(document.body, /^Close$/))
    await click(button(el.querySelector('[aria-label="Trips"]')!, /^New trip$/))
    const editor = document.querySelector('[data-trip-editor]')!
    const rows = () => [...editor.querySelectorAll('[data-letter-row]')]
    await act(async () => { type(rows()[0]!.querySelector('input')!, 'A') })
    await act(async () => { type(rows()[0]!.querySelector('select')!, 'F002') })
    await act(async () => { type(editor.querySelector('select[aria-label="Copy letters from another trip"]') as HTMLSelectElement, 'T001') })
    expect(editor.querySelector('[data-copy-ask]')!.textContent).toContain('Replace the 1 letter row(s) here with India Dec 2026')
    expect((rows()[0]!.querySelector('select') as HTMLSelectElement).value).toBe('F002')
    await click(button(editor, /^Keep mine$/))
    expect(rows().map((r) => (r.querySelector('select') as HTMLSelectElement).value)).toEqual(['F002', '', ''])
    await act(async () => { type(editor.querySelector('select[aria-label="Copy letters from another trip"]') as HTMLSelectElement, 'T001') })
    await click(button(editor, /^Replace$/))
    expect(rows().map((r) => (r.querySelector('select') as HTMLSelectElement).value)).toEqual(['F001', 'F002'])
    await click(button(editor, /^Undo$/))
    expect(rows().map((r) => (r.querySelector('select') as HTMLSelectElement).value)).toEqual(['F002', '', ''])
  })

  it('a long factory name is shown whole (never cut), and a factory with no pickup profile says the AWB tools need one', async () => {
    const d = h.data()
    d.factories.push({ factory_id: 'F009', name: 'Jingdezhen Porcelain Works Co., Ltd.', pickup: '', address: '', contact: '', phone: '', active: true, notes: '', locked_count: 0 })
    h.api.factoryTrips.mockImplementation(async () => d as unknown)
    const el = await render()
    await click(button(el.querySelector('[aria-label="Trips"]')!, /^New trip$/))
    const editor = document.querySelector('[data-trip-editor]')!
    const row = editor.querySelectorAll('[data-letter-row]')[0]!
    await act(async () => { type(row.querySelector('input')!, 'A') })
    await act(async () => { type(row.querySelector('select')!, 'F009') })
    expect(row.querySelector('[data-wrap-select-label]')!.textContent).toBe('Jingdezhen Porcelain Works Co., Ltd.')
    expect(row.querySelector('[data-no-pickup]')!.textContent).toContain('No pickup profile yet')
    await act(async () => { type(row.querySelector('select')!, 'F001') })
    expect(row.querySelector('[data-no-pickup]')).toBeNull()
    // "+ New factory…" asks for the pickup profile too.
    await act(async () => { type(row.querySelector('select')!, '__new') })
    await act(async () => { type(row.querySelector('input[aria-label="New factory name"]') as HTMLInputElement, 'Jade Kiln') })
    await act(async () => { type(row.querySelector('input[aria-label="Pickup profile (AWB tools)"]') as HTMLInputElement, 'Jade Foshan') })
    await click(button(row, /^Add$/))
    expect(h.api.saveFactory).toHaveBeenCalledWith({ name: 'Jade Kiln', pickup: 'Jade Foshan' })
  })

  it('"Add D to China" shows no error on the D row until the owner saves', async () => {
    h.api.factoryTrips.mockImplementation(async () => ({ ...h.data(), waiting: [
      { listing_id: '7000000000000000009', title: '(D) CHINA vase', letter: 'D', trip_id: 'T002', trip: 'China Dec 2026', pinned_at: '', reason: 'letter_not_in_trip:D@China Dec 2026' },
    ] }) as unknown)
    const el = await render()
    await click(button(el, /^Unassigned \(1\)/))
    await click(button(el.querySelector('[data-waiting-row]')!, /^Add D to China Dec 2026$/))
    const editor = document.querySelector('[data-trip-editor]')!
    expect(editor.textContent).not.toContain('Choose a factory for')
    expect(editor.querySelector('.border-bad-line')).toBeNull()
    await click(button(editor, /^Save$/))
    expect(editor.querySelector('.border-bad-line')).toBeTruthy()
  })

  it('migration with disagreements: the listings are listed, Write it waits for "I checked these", and the list stays after writing', async () => {
    h.api.factoryTrips.mockImplementation(async () => ({ ...h.data(), migrated: false, source: 'legacy', trips: [], factories: [], conflicts: [], active_trip_id: '' }) as unknown)
    const mm = [{ listing_id: '7000000000000000077', lock: 'Malani', old_reader: 'Samarth' }]
    h.api.migrateFactoryTrips.mockImplementation(async (dry: boolean) => ({
      dry_run: dry, ok: false, factories_created: [], factories_reused: [], trip_id: 'T001', trip_created: true, letters_added: [], letters_conflicting: [],
      activated: true, active_other: '', locks_added: 1, pins_added: 0, already_locked: 0, no_letter: 0, candidates: 1, verify_mismatches: mm,
    }))
    const el = await render()
    await click(button(el, /^Migrate India Dec 2026$/))
    const plan = el.querySelector('[data-migration-plan]')!
    expect(plan.querySelector('[data-mismatch-list]')!.textContent).toContain('7000000000000000077 locked to Malani · tonight’s AWB tools read Samarth')
    expect(button(el, /^Write it$/).disabled).toBe(true)
    await act(async () => { (plan.querySelector('input[type="checkbox"]') as HTMLInputElement).click() })
    expect(button(el, /^Write it$/).disabled).toBe(false)
    h.api.factoryTrips.mockImplementation(async () => h.data() as unknown)
    await click(button(el, /^Write it$/))
    expect(el.textContent).toContain('Migrated with 1 listing to check (listed below).')
    expect(el.querySelector('[data-migration-check]')!.textContent).toContain('7000000000000000077')
    h.api.migrateFactoryTrips.mockReset()
  })
})
