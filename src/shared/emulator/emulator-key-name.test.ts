import { describe, expect, it } from 'vitest'
import { EMULATOR_KEY_NAMES, normalizeEmulatorKeyName } from './emulator-key-name'
import { buildServeSimKeyboardFramesForCode } from './emulator-keyboard-frame'

describe('emulator key names', () => {
  it('encodes every canonical key into a serve-sim HID down/up pair', () => {
    for (const key of EMULATOR_KEY_NAMES) {
      const frames = buildServeSimKeyboardFramesForCode(key)
      expect(frames, key).toHaveLength(2)
      expect(frames?.[0].type).toBe('down')
      expect(frames?.[1].type).toBe('up')
      expect(frames?.[0].usage).toBe(frames?.[1].usage)
    }
  })

  it('normalizes case-insensitive aliases and rejects unknown or prototype keys', () => {
    expect(normalizeEmulatorKeyName('backspace')).toBe('Backspace')
    expect(normalizeEmulatorKeyName('Return')).toBe('Enter')
    expect(normalizeEmulatorKeyName('esc')).toBe('Escape')
    expect(normalizeEmulatorKeyName('del')).toBe('Delete')
    expect(normalizeEmulatorKeyName('forward_delete')).toBe('Delete')
    expect(normalizeEmulatorKeyName('up')).toBe('ArrowUp')
    expect(normalizeEmulatorKeyName('arrow-left')).toBe('ArrowLeft')
    expect(normalizeEmulatorKeyName('pgdn')).toBe('PageDown')

    expect(normalizeEmulatorKeyName('')).toBeNull()
    expect(normalizeEmulatorKeyName('   ')).toBeNull()
    expect(normalizeEmulatorKeyName('Cmd+A')).toBeNull()
    expect(normalizeEmulatorKeyName('__proto__')).toBeNull()
    expect(normalizeEmulatorKeyName('constructor')).toBeNull()
  })
})
