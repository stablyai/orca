import { describe, expect, it } from 'vitest'
import { deriveGeneratedTabTitle } from './agent-tab-title'
import { resolvePaneHeaderTitle } from './pane-header-title'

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

  it.each([
    ['1. Fix login timeout\n2. Add a test', 'Fix login timeout'],
    ['1. Fix login timeout 2. Add a test', 'Fix login timeout'],
    ['1) Fix login timeout 2) Add a test', 'Fix login timeout'],
    ['01) Fix login timeout 02) Add a test', 'Fix login timeout'],
    ['1.Fix login timeout 2.Add a test', 'Fix login timeout'],
    ['1.UI polish 2.Add tests', 'UI polish'],
    ['1、修复登录超时 2、补测试', '修复登录超时'],
    ['1.修复登录超时 2.补测试', '修复登录超时'],
    ['1. Upgrade Node to 2.5 first', 'Upgrade Node to 2.5 first']
  ])('names a numbered list after its first item: %s', (prompt, title) => {
    expect(deriveGeneratedTabTitle(prompt)).toBe(title)
    expect(resolvePaneHeaderTitle({ agentStatus: { agentType: 'codex', prompt } }).title).toBe(
      title
    )
  })

  it.each(['1.MD needs updating', '3.X to 4.X migration'])(
    'keeps the number of a file name or version in the pane header title: %s',
    (prompt) => {
      expect(resolvePaneHeaderTitle({ agentStatus: { agentType: 'codex', prompt } }).title).toBe(
        prompt
      )
    }
  )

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
    expect(deriveGeneratedTabTitle('1. https://example.com 2. Add a test')).toBe('Add a test')
    expect(deriveGeneratedTabTitle('https://example.com')).toBeNull()
  })

  it.each([
    ["Don't crash on startup", "Don't crash on startup"],
    ["fix O'Brien lookup", "Fix O'Brien lookup"],
    ["corrige l'app qui plante", "Corrige l'app qui plante"],
    ['Can\u2019t reproduce the login bug', 'Can\u2019t reproduce the login bug'],
    ['fix cafe\u0301\u2019s menu', 'Fix cafe\u0301\u2019s menu'],
    ['let\u2019s fix login', 'Fix login']
  ])('keeps the apostrophe inside a word of %s', (prompt, title) => {
    expect(deriveGeneratedTabTitle(prompt)).toBe(title)
  })

  it.each([
    ["fix 'quoted' text", 'Fix quoted text'],
    ["fix the users' data", 'Fix the users data'],
    ['\u2018로그인\u2019을 수정', '로그인 을 수정'],
    ["ユーザー'admin'を削除", 'ユーザー admin を削除'],
    ["คลิก 'บันทึก'แล้ว", 'คลิก บันทึก แล้ว'],
    ["לחץ על ה'כפתור'", 'לחץ על ה כפתור']
  ])('drops the quote marks around a word of %s', (prompt, title) => {
    expect(deriveGeneratedTabTitle(prompt)).toBe(title)
  })

  it('does not end a cut title with an apostrophe', () => {
    expect(deriveGeneratedTabTitle(`${'a'.repeat(39)}'bc`)).toBe(`A${'a'.repeat(38)}`)
  })

  it('keeps a complete final word ending at the 40-char limit while dropping mid-word cuts', () => {
    expect(deriveGeneratedTabTitle('Fix authentication middleware validation bug')).toBe(
      'Fix authentication middleware validation'
    )
    expect(deriveGeneratedTabTitle('Fix authentication middleware validations bug')).toBe(
      'Fix authentication middleware'
    )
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
