import { describe, expect, it } from 'vitest'
import { deriveGeneratedTabTitle } from './agent-tab-title'

describe('deriveGeneratedTabTitle', () => {
  it.each([
    ['ログインのバグを直して。テストも追加して', 'ログインのバグを直して'],
    ['ログインのバグを直して｡テストも追加して', 'ログインのバグを直して'],
    ['ログインのバグを直して！テストも追加して', 'ログインのバグを直して'],
    ['ログインのバグを直して；テストも追加して', 'ログインのバグを直して']
  ])('ends the title at full-width sentence punctuation: %s', (prompt, title) => {
    expect(deriveGeneratedTabTitle(prompt)).toBe(title)
  })

  it('keeps vowel signs and combining accents in the title', () => {
    expect(deriveGeneratedTabTitle('เพิ่มปุ่มค้นหา')).toBe('เพิ่มปุ่มค้นหา')
    expect(deriveGeneratedTabTitle('हिंदी में बटन जोड़ो')).toBe('हिंदी में बटन जोड़ो')
    expect(deriveGeneratedTabTitle('cafe\u0301 menu fix')).toBe('Cafe\u0301 menu fix')
    expect(deriveGeneratedTabTitle('fix the 👍\uFE0F button')).toBe('Fix the button')
    expect(deriveGeneratedTabTitle('step 1\uFE0F\u20E3 setup')).toBe('Step 1\uFE0F\u20E3 setup')
  })

  it('drops combining marks left without a base character', () => {
    expect(deriveGeneratedTabTitle('#\uFE0F\u20E3 tag')).toBe('Tag')
    expect(deriveGeneratedTabTitle('\u0301')).toBeNull()
  })

  it('keeps the clause after a leading full-width mark', () => {
    expect(deriveGeneratedTabTitle('？ログインが壊れた')).toBe('ログインが壊れた')
  })
})
