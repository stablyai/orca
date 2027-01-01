import { describe, expect, it } from 'vitest'
import {
  parseUsagePaceColorThresholds,
  serializeUsagePaceColorThresholds,
  usageWindowPaceBand
} from './usage-pace'

const HOUR = 3_600_000

describe('usage pace thresholds', () => {
  it('reads what the mobile app stores and repairs bad values', () => {
    expect(
      parseUsagePaceColorThresholds('{"greenMaxOverPacePct":3,"yellowMaxOverPacePct":8}')
    ).toEqual({ greenMaxOverPacePct: 3, yellowMaxOverPacePct: 8 })
    expect(
      parseUsagePaceColorThresholds('{"greenMaxOverPacePct":20,"yellowMaxOverPacePct":4}')
    ).toEqual({ greenMaxOverPacePct: 20, yellowMaxOverPacePct: 20 })
    expect(parseUsagePaceColorThresholds('not json')).toEqual({
      greenMaxOverPacePct: 5,
      yellowMaxOverPacePct: 10
    })
    const round = parseUsagePaceColorThresholds(
      serializeUsagePaceColorThresholds({ greenMaxOverPacePct: 7, yellowMaxOverPacePct: 99 })
    )
    expect(round).toEqual({ greenMaxOverPacePct: 7, yellowMaxOverPacePct: 50 })
  })

  it('bands a window by how far it runs over even pace', () => {
    const thresholds = { greenMaxOverPacePct: 5, yellowMaxOverPacePct: 10 }
    // Halfway through a 5h window, even pace is 50%.
    const at = (usedPercent: number) =>
      usageWindowPaceBand(
        { usedPercent, windowMinutes: 300, resetsAt: 2.5 * HOUR, resetDescription: null },
        0,
        thresholds
      )
    expect(at(55)).toBe('green')
    expect(at(60)).toBe('yellow')
    expect(at(61)).toBe('red')
    expect(at(100)).toBe('red')
  })
})
