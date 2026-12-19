import { describe, expect, it } from 'vitest'
import { findProseUrlEnd, splitAtProseUrlTerminators } from './prose-url-boundary'

describe('splitAtProseUrlTerminators', () => {
  it.each([
    ['시안(https://x.com/a)대로 구현', ['시안(https://x.com/a)', '', '대로 구현']],
    [
      '(https://a.com/x)대로 (https://b.com/y)도',
      ['(https://a.com/x)', '', '대로 (https://b.com/y)', '', '도']
    ],
    ['https://a.com/x)가)나', ['https://a.com/x)', '', '가)나']],
    ['https://namu.wiki/w/(여자)아이들', ['https://namu.wiki/w/(여자)아이들']],
    ['https://ja.wikipedia.org/wiki/(株)東芝', ['https://ja.wikipedia.org/wiki/(株)東芝']],
    ['https://a.com/items[0]данные', ['https://a.com/items[0]данные']],
    ['[https://a.com/x]대로', ['[https://a.com/x]대로']],
    ['(https://x.com/a)abc', ['(https://x.com/a)abc']],
    ['見て https://a.com/x。続き', ['見て https://a.com/x', '。', '続き']],
    ['查看 https://example.com这是中文说明', ['查看 https://example.com', '', '这是中文说明']],
    [
      '查看 https://example.com/docs这是网址后面的中文说明',
      ['查看 https://example.com/docs', '', '这是网址后面的中文说明']
    ],
    ['https://中文.com这是说明', ['https://中文.com', '', '这是说明']],
    ['www.example.com这是说明', ['www.example.com', '', '这是说明']],
    ['https://example.com/pathに移動', ['https://example.com/path', '', 'に移動']],
    ['https://example.com/2024年夏季', ['https://example.com/2024年夏季']],
    [
      'https://ja.wikipedia.org/wiki/ジョン・スミス',
      ['https://ja.wikipedia.org/wiki/ジョン・スミス']
    ]
  ])('%s', (text, pieces) => {
    expect(splitAtProseUrlTerminators(text)).toEqual(pieces)
  })
})

describe('findProseUrlEnd', () => {
  it.each([
    ['https://x.com/a)대로', 16],
    ['https://namu.wiki/w/(여자)아이들', -1],
    ['https://namu.wiki/w/(여자)아이들 참고', 27],
    ['https://a.com/x。続き', 15],
    ['https://a.com/x', -1],
    ['https://example.com这是中文说明', 19],
    ['https://example.com/docs这是网址后面的中文说明', 24],
    ['https://example.com/2024年夏季', -1]
  ])('%s', (text, end) => {
    expect(findProseUrlEnd(text)).toBe(end)
  })
})
