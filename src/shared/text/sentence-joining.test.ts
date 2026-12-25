import { describe, expect, it } from 'vitest'
import {
  endsInCjkText,
  joinSentences,
  sentenceSeparatorAfter,
  sentenceStop
} from './sentence-joining'

describe('joining catalog sentences', () => {
  it('puts the stop after a closing mark that ends a Chinese sentence', () => {
    expect(
      joinSentences(['Option 键输入字符（安全的默认设置）', '选择"两个都"使用 Option 快捷键'])
    ).toBe('Option 键输入字符（安全的默认设置）。选择"两个都"使用 Option 快捷键')
  })

  it('adds nothing when the stop sits inside the closing mark', () => {
    expect(joinSentences(['（已完成。）', '下一句'])).toBe('（已完成。）下一句')
  })

  it('adds nothing when the stop sits inside a full-width quote', () => {
    expect(joinSentences(['＂上限に達しました。＂', '次へ'])).toBe('＂上限に達しました。＂次へ')
    expect(joinSentences(['＇完了。＇', '次へ'])).toBe('＇完了。＇次へ')
  })

  it('keeps a space after an ASCII-quoted path that ends in CJK text', () => {
    expect(joinSentences(["scandir '/Users/x/项目'", 'Next run in 1 hour.'])).toBe(
      "scandir '/Users/x/项目' Next run in 1 hour."
    )
  })

  it('skips empty sentences', () => {
    expect(joinSentences(['', '第一句', '', 'Second.'])).toBe('第一句。Second.')
  })

  it('treats Han text outside the BMP ideographs as CJK at the end of a sentence', () => {
    expect(endsInCjkText('人々')).toBe(true)
    expect(endsInCjkText('田中𠮷')).toBe(true)
    expect(endsInCjkText('応答が重複しました（人々）')).toBe(true)
    expect(sentenceStop('𠮷')).toBe('。')
    expect(sentenceSeparatorAfter('人々」')).toBe('。')
    expect(joinSentences(['人々」', '次へ'])).toBe('人々」。次へ')
  })
})
