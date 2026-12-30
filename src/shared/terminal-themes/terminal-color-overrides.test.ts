import { describe, expect, it } from 'vitest'
import { withTerminalColorOverrides } from './terminal-color-overrides'

describe('withTerminalColorOverrides', () => {
  // Why: the hex field stores pasted text verbatim, and padded hex breaks the opacity channel math.
  it('trims padded values and ignores whitespace-only ones', () => {
    const theme = { background: '#2e3440', cursor: '#d8dee9' }
    expect(withTerminalColorOverrides(theme, { background: ' #1e1e2e', cursor: '  ' })).toEqual({
      background: '#1e1e2e',
      cursor: '#d8dee9'
    })
  })
})
