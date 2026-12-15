import { describe, expect, it } from 'vitest'
import { parsePluginAppThemeArtifact } from './plugin-theme-artifact'

const TOKENS = { '--background': '#101010', '--foreground': '#f0f0f0' }
const theme = (composer: unknown): string =>
  JSON.stringify({ base: 'dark', tokens: TOKENS, composer })

describe('app theme composer', () => {
  it('leaves a theme without composer unchanged', () => {
    expect(
      parsePluginAppThemeArtifact(JSON.stringify({ base: 'dark', tokens: TOKENS }))
    ).not.toHaveProperty('composer')
  })

  it('keeps a valid composer in both modes', () => {
    const composer = {
      caret: { style: 'smooth', width: 3, color: '#ff8fd8' },
      focusEdge: { color: '#b48cff', glow: 0.4, whileRunning: 'pulse' }
    }
    expect(parsePluginAppThemeArtifact(theme(composer), 'strict').composer).toEqual(composer)
    expect(parsePluginAppThemeArtifact(theme(composer)).composer).toEqual(composer)
  })

  it('refuses out-of-range, unknown and unpaintable values when authoring', () => {
    for (const composer of [
      { caret: { width: 5 } },
      { caret: { width: 0.5 } },
      { caret: { style: 'block' } },
      { focusEdge: { glow: 1.5 } },
      { focusEdge: { whileRunning: 'spin' } },
      { focusEdge: { color: 'var(--primary)' } },
      { focusEdge: { color: 'currentColor' } },
      { blur: 4 }
    ]) {
      expect(() => parsePluginAppThemeArtifact(theme(composer), 'strict')).toThrow()
    }
  })

  it('reads each bad value as unset on installed themes and keeps the rest', () => {
    const parsed = parsePluginAppThemeArtifact(
      theme({
        caret: { style: 'block', width: 9, color: '#ff8fd8' },
        focusEdge: { color: 'url(x)', glow: 0.5, whileRunning: 'spin', later: true },
        later: {}
      })
    )
    expect(parsed.composer).toEqual({
      caret: { color: '#ff8fd8' },
      focusEdge: { glow: 0.5 }
    })
    expect(parsePluginAppThemeArtifact(theme('smooth')).composer).toBeUndefined()
    expect(parsePluginAppThemeArtifact(theme({ caret: 3 })).composer).toEqual({})
  })
})
