// @vitest-environment happy-dom
import { describe, it, expect, beforeEach } from 'vitest'
import { lastLimits, rememberLimits, statedLimits } from './shopLimits'

describe('the limits the phone counts against (review, 6 Dec)', () => {
  beforeEach(() => localStorage.clear())

  it('an answer from an older backend (no figures) means the proven 100 / 50', () => {
    expect(statedLimits({})).toEqual({ maxSkus: 100, nameMax: 50 })
    expect(statedLimits({ max_skus: 150, value_name_max: 80 })).toEqual({ maxSkus: 150, nameMax: 80 })
  })

  it('before any answer: the last figures this phone was told, else the proven ones', () => {
    expect(lastLimits('HZ', 'L1')).toEqual({ maxSkus: 100, nameMax: 50 })
    rememberLimits('HZ', 'L1', { maxSkus: 150, nameMax: 80 })
    expect(lastLimits('HZ', 'L1')).toEqual({ maxSkus: 150, nameMax: 80 })
    // The name length is the shop's; the cap is the listing's.
    expect(lastLimits('HZ', 'L2')).toEqual({ maxSkus: 100, nameMax: 80 })
    expect(lastLimits('PM', 'L1')).toEqual({ maxSkus: 150, nameMax: 50 })
  })
})
