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

  it.each([
    ['Fix package.json scripts. Add a test.', 'Fix package.json scripts'],
    ['Upgrade Python to 3.12', 'Upgrade Python to 3.12'],
    ['Update ./package.json scripts', 'Update package.json scripts'],
    ['Fix abcdefghijklmnopqrstuvwxyzabcdefghi.json', 'Fix abcdefghijklmnopqrstuvwxyzabcdefghi']
  ])('keeps dots inside file names and versions: %s', (prompt, title) => {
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

  it('keeps the clause after a leading URL line or ASCII sentence punctuation', () => {
    expect(
      deriveGeneratedTabTitle('https://github.com/stablyai/orca/issues/123\nFix login timeout')
    ).toBe('Fix login timeout')
    expect(
      deriveGeneratedTabTitle('https://github.com/stablyai/orca/issues/123\nBug: fix login timeout')
    ).toBe('Fix login timeout')
    expect(deriveGeneratedTabTitle('Bug: ... login hangs')).toBe('Login hangs')
    expect(deriveGeneratedTabTitle('.env file is missing API key')).toBe(
      'Env file is missing API key'
    )
    expect(deriveGeneratedTabTitle('...fix auth timeout')).toBe('Fix auth timeout')
    expect(deriveGeneratedTabTitle('? why does login fail')).toBe('Why does login fail')
    expect(deriveGeneratedTabTitle('https://example.com')).toBeNull()
  })

  it('keeps a hyphenated leading word that starts like a ticket prefix', () => {
    expect(deriveGeneratedTabTitle('[feature-flags] cleanup stale flags')).toBe(
      'Feature flags cleanup stale flags'
    )
    expect(deriveGeneratedTabTitle('`pr-review` skill fails on windows')).toBe(
      'Pr review skill fails on windows'
    )
    expect(deriveGeneratedTabTitle('(task-runner) broken on linux')).toBe(
      'Task runner broken on linux'
    )
    expect(deriveGeneratedTabTitle('> pr-1234 follow-up')).toBe('Pr 1234 follow up')
    expect(deriveGeneratedTabTitle('Bug: fix login timeout')).toBe('Fix login timeout')
    expect(deriveGeneratedTabTitle('Bug - fix login timeout')).toBe('Fix login timeout')
  })
})
