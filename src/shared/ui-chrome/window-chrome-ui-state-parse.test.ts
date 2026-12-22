import { describe, expect, it } from 'vitest'
import { parseWindowChromeUIState } from './window-chrome-ui-state-parse'

describe('parseWindowChromeUIState rightSidebarTopShare', () => {
  it('keeps a share strictly between 0 and 1', () => {
    expect(parseWindowChromeUIState({ rightSidebarTopShare: 0.3 })?.rightSidebarTopShare).toBe(0.3)
    expect(parseWindowChromeUIState({ rightSidebarTopShare: 0.95 })?.rightSidebarTopShare).toBe(
      0.95
    )
  })

  it('holds a share above the stacked cap to 0.95', () => {
    for (const share of [0.96, 0.99, 0.999]) {
      expect(parseWindowChromeUIState({ rightSidebarTopShare: share })?.rightSidebarTopShare).toBe(
        0.95
      )
    }
  })

  it.each([0, 1, 1.2, -0.25, Number.NaN, Number.POSITIVE_INFINITY, '0.5', null])(
    'drops %s',
    (rightSidebarTopShare) => {
      // The open flag keeps the record non-empty, so a dropped share reads as missing, not as no record.
      const parsed = parseWindowChromeUIState({ rightSidebarOpen: true, rightSidebarTopShare })
      expect(parsed?.rightSidebarOpen).toBe(true)
      expect(parsed?.rightSidebarTopShare).toBeUndefined()
    }
  )
})
