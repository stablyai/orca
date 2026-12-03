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

  it('keeps the clause after a leading full-width mark', () => {
    expect(deriveGeneratedTabTitle('？ログインが壊れた')).toBe('ログインが壊れた')
  })
})
