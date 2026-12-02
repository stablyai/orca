import { describe, expect, it } from 'vitest'
import { buildFontFamily, stripNerdFontMonoFromStack } from './monospace-font-family'

const FALLBACKS =
  '"SF Mono", "Menlo", "Monaco", "Cascadia Mono", "Consolas", "DejaVu Sans Mono", "Liberation Mono", "Orca Nerd Font Symbols", "Symbols Nerd Font Mono", "MesloLGS Nerd Font", "JetBrainsMono Nerd Font", "Hack Nerd Font", monospace'

describe('buildFontFamily', () => {
  it('quotes a single family ahead of the fallbacks, leaving out the one it names', () => {
    expect(buildFontFamily('JetBrains Mono')).toBe(`"JetBrains Mono", ${FALLBACKS}`)
    expect(buildFontFamily('menlo')).toBe(`"menlo", ${FALLBACKS.replace('"Menlo", ', '')}`)
    expect(buildFontFamily('  ')).toBe(FALLBACKS)
  })

  it('keeps every fallback for a plugin family', () => {
    expect(buildFontFamily('Menlo (acme.fonts)')).toBe(`"Menlo (acme.fonts)", ${FALLBACKS}`)
  })

  it('quotes each family of a list and lists a fallback only once', () => {
    expect(buildFontFamily('D2Coding, Consolas')).toBe(
      `"D2Coding", "Consolas", ${FALLBACKS.replace('"Consolas", ', '')}`
    )
  })

  it('leaves a listed generic or vendor keyword bare', () => {
    const chainWithoutMonospace = FALLBACKS.replace(', monospace', '')
    expect(buildFontFamily('Menlo, monospace')).toBe(
      `"Menlo", monospace, ${chainWithoutMonospace.replace('"Menlo", ', '')}`
    )
    expect(buildFontFamily('ui-monospace, Menlo')).toBe(
      `ui-monospace, "Menlo", ${FALLBACKS.replace('"Menlo", ', '')}`
    )
    expect(buildFontFamily(`"Cascadia Mono", 'D2Coding' ,, monospace`)).toBe(
      `"Cascadia Mono", "D2Coding", monospace, ${chainWithoutMonospace.replace('"Cascadia Mono", ', '')}`
    )
  })

  it('quotes a single keyword as typed, like any single family', () => {
    const chainWithoutMonospace = FALLBACKS.replace(', monospace', '')
    expect(buildFontFamily('monospace')).toBe(`"monospace", ${chainWithoutMonospace}`)
    expect(buildFontFamily('ui-monospace')).toBe(`"ui-monospace", ${chainWithoutMonospace}`)
  })

  it('strips a stray quote left at either end of an entry', () => {
    expect(buildFontFamily(`D2Coding", "Consolas`)).toBe(
      `"D2Coding", "Consolas", ${FALLBACKS.replace('"Consolas", ', '')}`
    )
  })
})

describe('stripNerdFontMonoFromStack', () => {
  it('falls back to the default monospace chain for Nerd Font Mono naming variants', () => {
    expect(stripNerdFontMonoFromStack('D2CodingLigature Nerd Font Mono')).toBe(FALLBACKS)
    expect(stripNerdFontMonoFromStack('D2KodingLigatureNerdFontMono')).toBe(FALLBACKS)
    expect(stripNerdFontMonoFromStack('JetBrainsMono Nerd Font Mono')).toBe(FALLBACKS)
    expect(stripNerdFontMonoFromStack('MesloLGS NF Mono')).toBe(FALLBACKS)
    expect(stripNerdFontMonoFromStack('Hack Nerd Font Mono')).toBe(FALLBACKS)
    expect(stripNerdFontMonoFromStack('CaskaydiaCove NFM')).toBe(FALLBACKS)
    expect(stripNerdFontMonoFromStack('JetBrainsMonoNFM-Regular')).toBe(FALLBACKS)
    expect(stripNerdFontMonoFromStack('D2Coding Nerd Font Complete Mono')).toBe(FALLBACKS)
    expect(stripNerdFontMonoFromStack('Hack Nerd Font Mono (acme.fonts)')).toBe(FALLBACKS)
  })

  it('drops Nerd Font Mono entries from a comma list while keeping safe siblings', () => {
    const chainWithoutMonospace = FALLBACKS.replace(', monospace', '')
    expect(stripNerdFontMonoFromStack('"D2CodingLigature Nerd Font Mono", "D2Coding"')).toBe(
      `"D2Coding", ${FALLBACKS}`
    )
    expect(stripNerdFontMonoFromStack('"D2CodingLigature Nerd Font Mono", monospace')).toBe(
      `monospace, ${chainWithoutMonospace}`
    )
  })

  it('returns null for non-Mono Nerd Fonts and regular monospace families', () => {
    expect(stripNerdFontMonoFromStack('D2CodingLigature Nerd Font')).toBeNull()
    expect(stripNerdFontMonoFromStack('CaskaydiaMono Nerd Font Propo')).toBeNull()
    expect(stripNerdFontMonoFromStack('MesloLGS NF')).toBeNull()
    expect(stripNerdFontMonoFromStack('JetBrains Mono')).toBeNull()
    expect(stripNerdFontMonoFromStack('SF Mono')).toBeNull()
    expect(stripNerdFontMonoFromStack('Menlo, Consolas')).toBeNull()
  })
})
