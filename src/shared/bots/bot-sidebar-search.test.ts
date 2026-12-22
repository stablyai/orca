import { describe, expect, it } from 'vitest'
import { matchBotSearchText } from './bot-sidebar-search'

describe('matchBotSearchText', () => {
  it('matches multi-word queries across unspaced CJK and mixed-script text while keeping spaced-script word starts', () => {
    expect(matchBotSearchText('修复登录页面崩溃', '修复 崩溃')).toEqual([
      { start: 0, end: 2 },
      { start: 6, end: 8 }
    ])
    expect(matchBotSearchText('PR审查助手', 'PR 审查')).toEqual([{ start: 0, end: 4 }])
    expect(matchBotSearchText('代码Review', '代码 review')).toEqual([{ start: 0, end: 8 }])
    expect(matchBotSearchText('コードレビュー担当', 'コード 担当')).toEqual([
      { start: 0, end: 3 },
      { start: 7, end: 9 }
    ])
    // Surrogate-pair Han (CJK Extension B) before a Latin token still starts a word.
    expect(matchBotSearchText('𠀀Review', '𠀀 review')).toEqual([{ start: 0, end: 8 }])
    // Spaced-script tokens still require a word start.
    expect(matchBotSearchText('Challenge Reviewer', 'rev eng')).toBeNull()
    expect(matchBotSearchText('𐐀Review', '𐐀 review')).toBeNull()
  })
})
