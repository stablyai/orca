import { expect, it } from 'vitest'
import { markdownPlainLine } from './markdown-plain-line'

it('keeps the underscores inside a word written outside ASCII', () => {
  for (const line of ['設定_名_を確認', 'Проверь файл_конфиг_сейчас', 'café_noir_ ok']) {
    expect(markdownPlainLine(line)).toBe(line)
  }
  expect(markdownPlainLine('_강조_ 표시 and _italic_ word')).toBe('강조 표시 and italic word')
})
