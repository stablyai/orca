import { describe, expect, it } from 'vitest'
import { monogramFontScale, monogramWidthEm, suggestRepoMonogram } from './repo-monogram'

describe('suggestRepoMonogram', () => {
  it('abbreviates names the way people do', () => {
    expect(suggestRepoMonogram('orca')).toBe('OR')
    expect(suggestRepoMonogram('orca-internal')).toBe('OI')
    expect(suggestRepoMonogram('myApp')).toBe('MA')
    expect(suggestRepoMonogram('terraform_modules')).toBe('TM')
    expect(suggestRepoMonogram('customer-onboarding-flow')).toBe('CO')
    expect(suggestRepoMonogram('x')).toBe('X')
  })

  it('ignores filler words and splits digits off', () => {
    expect(suggestRepoMonogram('next.js')).toBe('NE')
    expect(suggestRepoMonogram('the-platform')).toBe('PL')
    expect(suggestRepoMonogram('web3')).toBe('W3')
    expect(suggestRepoMonogram('dev')).toBe('DE')
  })

  it('steps to another abbreviation when one is taken', () => {
    expect(suggestRepoMonogram('orca', ['OR'])).toBe('OC')
    expect(suggestRepoMonogram('orca-internal', ['OI'])).toBe('OR')
    expect(suggestRepoMonogram('orca', ['or', 'OC'])).toBe('OA')
  })

  it('always uses the first character for non-Latin scripts even when taken', () => {
    expect(suggestRepoMonogram('東京')).toBe('東')
    expect(suggestRepoMonogram('東京', ['東'])).toBe('東')
    expect(suggestRepoMonogram('数据分析平台')).toBe('数')
    expect(suggestRepoMonogram('数据中台', ['数'])).toBe('数')
    expect(suggestRepoMonogram('数据看板', ['数'])).toBe('数')
    expect(suggestRepoMonogram('проект', ['П'])).toBe('П')
    expect(suggestRepoMonogram('orca-東京')).toBe('OR')
  })

  it('keeps the full first grapheme cluster for scripts with combining marks', () => {
    expect(suggestRepoMonogram('भुगतान-सेवा')).toBe('भु')
    expect(suggestRepoMonogram('क्षेत्र-सेवा')).toBe('क्षे')
    expect(suggestRepoMonogram('ผู้ใช้งาน')).toBe('ผู้')
    expect(suggestRepoMonogram('กิตติ')).toBe('กิ')
    expect(suggestRepoMonogram('شُكرًا')).toBe('شُ')
    expect(monogramFontScale('भु')).toBe(0.72)
  })

  it('uses one character for full-width Latin and digits like other wide glyphs', () => {
    expect(suggestRepoMonogram('ＡＢＣ')).toBe('Ａ')
    expect(suggestRepoMonogram('ＡＢＣツール')).toBe('Ａ')
    expect(suggestRepoMonogram('ａｂｃ')).toBe('Ａ')
    expect(suggestRepoMonogram('１２３-app')).toBe('１')
    expect(suggestRepoMonogram('orca-ＡＢＣ')).toBe('OR')
    expect(monogramFontScale('Ａ')).toBe(0.72)
  })

  it('reads a name macOS stored decomposed (NFD) like its composed form', () => {
    expect(suggestRepoMonogram('한글'.normalize('NFD'))).toBe('한')
    expect(suggestRepoMonogram('프로젝트 문서'.normalize('NFD'))).toBe('프')
    expect(suggestRepoMonogram('프로젝트 문서'.normalize('NFD'), ['프'])).toBe('프')
    expect(suggestRepoMonogram('résumé-builder'.normalize('NFD'))).toBe('RB')
  })
})

describe('monogramFontScale', () => {
  it('shrinks wide pairs so they stay inside the mark', () => {
    for (const text of ['WW', 'MW', 'OR', 'OI', 'W', '東京']) {
      expect(monogramFontScale(text) * monogramWidthEm(text)).toBeLessThanOrEqual(0.8 + 1e-9)
    }
    expect(monogramFontScale('WW')).toBeLessThan(monogramFontScale('OR'))
    expect(monogramFontScale('OI')).toBeCloseTo(0.8 / 1.06, 2)
  })

  it('caps single letters by height', () => {
    expect(monogramFontScale('O')).toBe(0.72)
  })
})
