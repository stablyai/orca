import { describe, expect, it } from 'vitest'
import { resolveEditorFontStack } from './editor-typography'

const DEFAULT_FALLBACKS =
  '"SF Mono", "Menlo", "Monaco", "Cascadia Mono", "Consolas", "DejaVu Sans Mono", "Liberation Mono", "Orca Nerd Font Symbols", "Symbols Nerd Font Mono", "MesloLGS Nerd Font", "JetBrainsMono Nerd Font", "Hack Nerd Font", monospace'

describe('resolveEditorFontStack', () => {
  it('does not inherit a Nerd Font Mono terminal font when editorFontFamily is unset', () => {
    expect(
      resolveEditorFontStack({
        editorFontFamily: '',
        terminalFontFamily: 'D2CodingLigature Nerd Font Mono'
      })
    ).toBe(DEFAULT_FALLBACKS)
  })

  it('preserves an explicitly configured editorFontFamily even if it is a Nerd Font Mono variant', () => {
    expect(
      resolveEditorFontStack({
        editorFontFamily: 'Courier New',
        terminalFontFamily: 'D2CodingLigature Nerd Font Mono'
      })
    ).toBe(`"Courier New", ${DEFAULT_FALLBACKS}`)
    expect(
      resolveEditorFontStack({
        editorFontFamily: 'D2CodingLigature Nerd Font Mono',
        terminalFontFamily: 'Menlo'
      })
    ).toBe(`"D2CodingLigature Nerd Font Mono", ${DEFAULT_FALLBACKS}`)
  })

  it('keeps inheriting a non-Mono terminal font when editorFontFamily is unset', () => {
    expect(
      resolveEditorFontStack({
        editorFontFamily: '',
        terminalFontFamily: 'D2CodingLigature Nerd Font'
      })
    ).toBe(`"D2CodingLigature Nerd Font", ${DEFAULT_FALLBACKS}`)
    expect(
      resolveEditorFontStack({
        editorFontFamily: '',
        terminalFontFamily: 'Menlo'
      })
    ).toBe(`"Menlo", ${DEFAULT_FALLBACKS.replace('"Menlo", ', '')}`)
  })
})
