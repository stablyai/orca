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
      '(https://a.example/?next=((https://b.example/))日本)대로',
      ['(https://a.example/?next=((https://b.example/))日本)', '', '대로']
    ],
    ['url=(https://b.com/y)대로', ['url=(https://b.com/y)', '', '대로']],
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
    ['https://a.com/x。続き', 15],
    ['https://a.com/x', -1]
  ])('%s', (text, end) => {
    expect(findProseUrlEnd(text)).toBe(end)
  })
})

// Both callers must agree, and empty odd pieces keep later URLs discoverable.
it.each<[string, string[], number]>([
  ['https://a.com这是?"', ['https://a.com', '', '这是?"'], 13],
  ['https://a中文.com这是', ['https://a中文.com', '', '这是'], 15],
  ['www.a.com这是', ['www.a.com', '', '这是'], 9],
  [
    'https://a.com中文https://b.com/y中文',
    ['https://a.com', '', '中文', '', 'https://b.com/y', '', '中文'],
    13
  ],
  [
    'https://a.com**和**https://b.com**',
    ['https://a.com**', '', '和', '', '**https://b.com**'],
    15
  ],
  ['https://a.com/www.2024年', ['https://a.com/www.2024年'], -1],
  ['https://a.com/wiki/(abc中文)', ['https://a.com/wiki/(abc中文)'], -1],
  ['https://a.com/?q=abc中文', ['https://a.com/?q=abc中文'], -1],
  ["https://a.com/?q='https://b.com/x中文", ["https://a.com/?q='https://b.com/x中文"], -1],
  ["https://a.com/?'https://b.com/x中文", ["https://a.com/?'https://b.com/x中文"], -1],
  ['https://a.com/x中文"v1.0"', ['https://a.com/x', '', '中文"v1.0"'], 15],
  ['https://a.com/x中文www.jpg.', ['https://a.com/x中文www.jpg.'], -1],
  ['https://a.com/README中文.md', ['https://a.com/README中文.md'], -1],
  ['https://a.com/API文档/index.html', ['https://a.com/API文档/index.html'], -1],
  ['http://localhost:3000查看/v1.0', ['http://localhost:3000', '', '查看/v1.0'], 21],
  ['http://user:123中文@host.com', ['http://user:123中文@host.com'], -1]
])('keeps CJK prose boundaries consistent for %s', (text, pieces, end) => {
  expect(splitAtProseUrlTerminators(text)).toEqual(pieces)
  expect(findProseUrlEnd(text)).toBe(end)
})
