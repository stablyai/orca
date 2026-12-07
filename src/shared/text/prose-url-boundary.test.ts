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
    [
      'https://a.example/?next=(https://b.example/)日本',
      ['https://a.example/?next=(https://b.example/)日本']
    ],
    [
      '(https://a.example/?next=(https://b.example/)日本)대로',
      ['(https://a.example/?next=(https://b.example/)日本)', '', '대로']
    ],
    [
      'https://a.example/(open (https://b.example/)日本',
      ['https://a.example/(open (https://b.example/)', '', '日本']
    ],
    [
      '(https://a.com/x),(https://b.com/y)대로',
      ['(https://a.com/x),(https://b.com/y)', '', '대로']
    ],
    [
      '{"a":"https://a.com/(x","b":"(https://b.com/y)대로"}',
      ['{"a":"https://a.com/(x","b":"(https://b.com/y)', '', '대로"}']
    ],
    ['https://a.com/items[0]данные', ['https://a.com/items[0]данные']],
    ['[https://a.com/x]대로', ['[https://a.com/x]대로']],
    ['(https://x.com/a)abc', ['(https://x.com/a)abc']],
    ['見て https://a.com/x。続き', ['見て https://a.com/x', '。', '続き']]
  ])('%s', (text, pieces) => {
    expect(splitAtProseUrlTerminators(text)).toEqual(pieces)
  })
})

describe('findProseUrlEnd', () => {
  it.each([
    ['https://x.com/a)대로', 16],
    ['https://namu.wiki/w/(여자)아이들', -1],
    ['https://namu.wiki/w/(여자)아이들 참고', 27],
    ['https://a.example/?next=(https://b.example/)日本', -1],
    ['https://a.example/?next=(https://b.example/)日本 참고', 46],
    ['https://a.com/x。続き', 15],
    ['https://a.com/x', -1]
  ])('%s', (text, end) => {
    expect(findProseUrlEnd(text)).toBe(end)
  })
})
