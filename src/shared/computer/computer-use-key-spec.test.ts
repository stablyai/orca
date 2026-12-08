import { describe, expect, it } from 'vitest'
import {
  computerUseHotkeyValidationMessage,
  computerUsePressKeyValidationMessage,
  splitComputerUseKeySpec
} from './computer-use-key-spec'

describe('computer-use key spec parsing', () => {
  it('tokenizes bare plus, plus chords, and spaced chords consistently', () => {
    expect(splitComputerUseKeySpec('+')).toEqual(['+'])
    expect(splitComputerUseKeySpec(' + ')).toEqual(['+'])
    expect(splitComputerUseKeySpec(' space ')).toEqual(['space'])
    expect(splitComputerUseKeySpec('Cmd + A')).toEqual(['Cmd', 'A'])
    expect(splitComputerUseKeySpec('cmd++')).toEqual(['cmd', '+'])
    expect(splitComputerUseKeySpec('ctrl+shift++')).toEqual(['ctrl', 'shift', '+'])
    expect(splitComputerUseKeySpec('shift + +')).toEqual(['shift', '+'])
  })

  it('accepts valid press-key and hotkey specs including literal plus', () => {
    expect(computerUsePressKeyValidationMessage('+')).toBeNull()
    expect(computerUsePressKeyValidationMessage(' + ')).toBeNull()
    expect(computerUsePressKeyValidationMessage(' space ')).toBeNull()

    expect(computerUseHotkeyValidationMessage('Cmd + A')).toBeNull()
    expect(computerUseHotkeyValidationMessage('cmd++')).toBeNull()
    expect(computerUseHotkeyValidationMessage('ctrl+shift++')).toBeNull()
    expect(computerUseHotkeyValidationMessage('shift + +')).toBeNull()
  })

  it('rejects empty, malformed, and multi-key specs', () => {
    for (const invalid of [
      '',
      '   ',
      '++',
      '+++',
      '+ +',
      'cmd+',
      'cmd + ',
      '+a',
      'cmd++a',
      'cmd+++',
      'cmd+a+',
      'ctrl+\u0085q',
      '\u0085XF86PowerOff\u0085',
      'cmd+\u00a0q',
      'ctrl+shift+e\u200bsc',
      `a${' '.repeat(300)}b`
    ]) {
      expect(splitComputerUseKeySpec(invalid), invalid).toBeNull()
      expect(computerUsePressKeyValidationMessage(invalid), invalid).not.toBeNull()
      expect(computerUseHotkeyValidationMessage(invalid), invalid).not.toBeNull()
    }

    expect(computerUseHotkeyValidationMessage('a+b')).not.toBeNull()
    expect(computerUseHotkeyValidationMessage('a++')).not.toBeNull()
    expect(computerUseHotkeyValidationMessage('cmd+shift')).not.toBeNull()
    expect(computerUsePressKeyValidationMessage('cmd++')).not.toBeNull()
  })
})
