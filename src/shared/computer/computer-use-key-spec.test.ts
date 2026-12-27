import { describe, expect, it } from 'vitest'
import {
  computerUseHotkeyValidationMessage,
  computerUsePressKeyValidationMessage,
  splitComputerUseKeySpec
} from './computer-use-key-spec'

describe('computer-use key spec parsing', () => {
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

  it('still accepts a spaced modifier phrase and a trimmed spare key', () => {
    expect(computerUseHotkeyValidationMessage('cmd or ctrl+a')).toBeNull()
    expect(computerUseHotkeyValidationMessage('  cmd + a  ')).toBeNull()
    expect(computerUsePressKeyValidationMessage(' Return ')).toBeNull()
  })

  it('rejects ASCII whitespace inside a key name', () => {
    for (const key of ['a b', 'a\tb', 'a\nb']) {
      expect(computerUsePressKeyValidationMessage(key), key).not.toBeNull()
      expect(computerUseHotkeyValidationMessage(`cmd+${key}`), key).not.toBeNull()
    }
  })
})
