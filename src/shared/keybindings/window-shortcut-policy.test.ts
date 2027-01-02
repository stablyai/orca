import { expect, it } from 'vitest'
import { matchesRecentTabSwitcherChord } from './window-shortcut-policy'

// Why: a saved tab-cycle shortcut takes precedence over the implicit reverse chord.
it('yields the reverse recent-tab chord to an explicit tab-cycle binding', () => {
  expect(
    matchesRecentTabSwitcherChord({ code: 'Tab', ctrlKey: true, shiftKey: true }, 'win32', {
      'tab.previousSameType': ['Ctrl+Shift+Tab']
    })
  ).toBe(false)
})
