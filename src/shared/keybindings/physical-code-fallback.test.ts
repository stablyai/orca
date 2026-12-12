import { describe, expect, it } from 'vitest'
import { keybindingFromInput } from './input'
import { keybindingMatchesInput } from './matching'

const PLATFORMS = ['darwin', 'linux', 'win32'] as const

function mod(platform: NodeJS.Platform): { meta: boolean; control: boolean } {
  return platform === 'darwin' ? { meta: true, control: false } : { meta: false, control: true }
}

describe('physical KeyX/DigitN fallback', () => {
  it.each(PLATFORMS)('ignores named keys reported on a letter or digit position on %s', (p) => {
    for (const key of ['Undo', 'Redo', 'Clear', 'ContextMenu', 'Help', 'Pause', 'Convert']) {
      expect(keybindingMatchesInput('Mod+Z', { key, code: 'KeyZ', ...mod(p) }, p), key).toBe(false)
      expect(keybindingMatchesInput('Mod+1', { key, code: 'Digit1', ...mod(p) }, p), key).toBe(
        false
      )
      expect(keybindingFromInput({ key, code: 'KeyZ', ...mod(p) }, p).ok, key).toBe(false)
    }
  })

  it('ignores a named key on an Option letter position on macOS', () => {
    const input = { key: 'Undo', code: 'KeyZ', alt: true }
    expect(keybindingMatchesInput('Alt+Z', input, 'darwin')).toBe(false)
    expect(keybindingFromInput(input, 'darwin').ok).toBe(false)
  })

  it.each(['linux', 'win32'] as const)('still matches non-Latin letters by position on %s', (p) => {
    const input = { key: 'я', code: 'KeyZ', control: true }
    expect(keybindingMatchesInput('Mod+Z', input, p)).toBe(true)
    expect(keybindingFromInput(input, p)).toEqual({ ok: true, value: 'Mod+Z' })
  })

  it.each(PLATFORMS)('still matches dead and unidentified keys by position on %s', (p) => {
    expect(keybindingMatchesInput('Mod+Z', { key: 'Dead', code: 'KeyZ', ...mod(p) }, p)).toBe(true)
    expect(
      keybindingMatchesInput('Mod+Z', { key: 'Unidentified', code: 'KeyZ', ...mod(p) }, p)
    ).toBe(true)
  })

  it('still matches macOS Option-composed letters by position', () => {
    expect(keybindingMatchesInput('Alt+C', { key: 'ç', code: 'KeyC', alt: true }, 'darwin')).toBe(
      true
    )
    expect(
      keybindingMatchesInput('Alt+E', { key: 'Dead', code: 'KeyE', alt: true }, 'darwin')
    ).toBe(true)
  })
})
