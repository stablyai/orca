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

  it('uses one character for non-Latin scripts and steps across single characters when taken', () => {
    expect(suggestRepoMonogram('東京')).toBe('東')
    expect(suggestRepoMonogram('東京', ['東'])).toBe('京')
    expect(suggestRepoMonogram('数据分析平台')).toBe('数')
    expect(suggestRepoMonogram('数据中台', ['数'])).toBe('据')
    expect(suggestRepoMonogram('数据看板', ['数', '据'])).toBe('看')
    expect(suggestRepoMonogram('проект')).toBe('П')
    expect(suggestRepoMonogram('orca-東京')).toBe('OR')
  })

  it('reads a name macOS stored decomposed (NFD) like its composed form', () => {
    expect(suggestRepoMonogram('한글'.normalize('NFD'))).toBe('한')
    expect(suggestRepoMonogram('프로젝트 문서'.normalize('NFD'))).toBe('프')
    expect(suggestRepoMonogram('프로젝트 문서'.normalize('NFD'), ['프'])).toBe('문')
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
