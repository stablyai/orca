import { describe, expect, it } from 'vitest'
import { buildKeybindingSearchMatcher } from './search-query'

describe('buildKeybindingSearchMatcher', () => {
  it.each([
    ['shift+command+r', 'darwin', 'Mod+Shift+R', true],
    ['shift', 'darwin', 'Mod+Shift+R', true],
    ['cmd+sh', 'darwin', 'Mod+Shift+R', true],
    ['ctrl+shift+r', 'win32', 'Mod+Shift+R', true],
    ['super+shift+k', 'linux', 'Cmd+Shift+K', true],
    ['cmd+com', 'darwin', 'Mod+Shift+R', false],
    ['cmd+r', 'darwin', 'Mod+Shift+R', false]
  ] as const)('%s on %s finds %s: %s', (query, platform, binding, expected) => {
    expect(buildKeybindingSearchMatcher(query, platform)('app.forceReload', [binding])).toBe(
      expected
    )
  })
})
