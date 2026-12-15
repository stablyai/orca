import { describe, expect, it } from 'vitest'
import { resolveTerminalColorSchemeMode } from './terminal-color-scheme-protocol'

describe('resolveTerminalColorSchemeMode', () => {
  it('follows app theme when Match dark mode is on (#66860)', () => {
    expect(
      resolveTerminalColorSchemeMode({ theme: 'light', terminalUseSeparateLightTheme: true }, false)
    ).toBe('light')
    expect(
      resolveTerminalColorSchemeMode({ theme: 'dark', terminalUseSeparateLightTheme: true }, true)
    ).toBe('dark')
  })

  it('reports dark when Match dark mode is off under a light app theme (#66860)', () => {
    expect(
      resolveTerminalColorSchemeMode(
        { theme: 'light', terminalUseSeparateLightTheme: false },
        false
      )
    ).toBe('dark')
  })

  it('uses system preference when theme is system', () => {
    expect(
      resolveTerminalColorSchemeMode({ theme: 'system', terminalUseSeparateLightTheme: true }, true)
    ).toBe('dark')
    expect(
      resolveTerminalColorSchemeMode(
        { theme: 'system', terminalUseSeparateLightTheme: false },
        false
      )
    ).toBe('dark')
  })
})
