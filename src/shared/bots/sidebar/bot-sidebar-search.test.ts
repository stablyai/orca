import { describe, expect, it } from 'vitest'
import { matchBotSearchText } from './bot-sidebar-search'

describe('matchBotSearchText kana voicing marks', () => {
  it.each([
    ['バス当番', 'パス'],
    ['バス当番', 'ハス'],
    ['パス管理', 'バス'],
    ['かき当番', 'がき'],
    ['がき当番', 'かき']
  ])('does not match %s with %s', (name, query) => {
    expect(matchBotSearchText(name, query)).toBeNull()
    expect(matchBotSearchText(name.normalize('NFD'), query)).toBeNull()
  })

  it('keeps a voicing mark on kana and drops it elsewhere', () => {
    const name = 'カ\u309aReview Eng'

    expect(matchBotSearchText(name, 'カ')).toBeNull()
    expect(matchBotSearchText(name, 'カ eng')).toBeNull()
    expect(matchBotSearchText(`${name} カ`, 'カ')).toEqual([{ start: 13, end: 14 }])
    expect(matchBotSearchText(name, 'eng rev')).toEqual([
      { start: 2, end: 5 },
      { start: 9, end: 12 }
    ])

    const latin = 'A\u3099Review Eng'
    expect(matchBotSearchText(latin, 'areview')).toEqual([{ start: 0, end: 8 }])
    expect(matchBotSearchText(latin, 'eng rev')).toBeNull()
  })

  it('marks the voiced word in composed and decomposed text', () => {
    const name = 'ハス当番とバス当番'

    expect(matchBotSearchText(name, 'バス'.normalize('NFD'))).toEqual([{ start: 5, end: 7 }])
    expect(matchBotSearchText(name.normalize('NFD'), 'バス')).toEqual([{ start: 5, end: 8 }])
  })
})
