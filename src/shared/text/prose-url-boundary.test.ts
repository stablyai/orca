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
    // A bare url glued straight into CJK prose ends where the letters start.
    ['https://example.com这是中文说明', ['https://example.com', '这是中文说明']],
    [
      'https://example.com/docs这是网址后面的中文说明',
      ['https://example.com/docs', '这是网址后面的中文说明']
    ],
    // Letters glued to Cyrillic stay one piece: only CJK scripts cut.
    ['https://a.com/xданные', ['https://a.com/xданные']],
    // A path segment keeps its CJK when no ascii letter sits before it.
    ['https://a.com/wiki/中文', ['https://a.com/wiki/中文']]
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
    ['https://a.com/items[0]данные', -1]
  ])('%s', (text, end) => {
    expect(findProseUrlEnd(text)).toBe(end)
  })
})
