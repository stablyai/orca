import remarkParse from 'remark-parse'
import { unified } from 'unified'
import { expect, it } from 'vitest'
import { commentMarkdownParsePlugins } from './comment-markdown-parse-plugins'

type Node = { type: string; value?: string; url?: string; children?: Node[] }

function inline(markdown: string): string {
  const processor = unified().use(remarkParse).use(commentMarkdownParsePlugins)
  const show = (node: Node): string => {
    const children = (node.children ?? []).map(show).join('')
    if (node.type === 'text') {
      return node.value ?? ''
    }
    return node.type === 'link' ? `link(${node.url})` : `${node.type}(${children})`
  }
  return show(processor.runSync(processor.parse(markdown), markdown))
}

it('pairs emphasis around a bare url cut at CJK punctuation', () => {
  expect(inline('下载：**https://example.com/ujes/**（2026-10-23 已上线）。')).toBe(
    'root(paragraph(下载：strong(link(https://example.com/ujes/))（2026-10-23 已上线）。))'
  )
  expect(inline('_https://a.com/x_。***https://b.com/y***、')).toBe(
    'root(paragraph(emphasis(link(https://a.com/x))。emphasis(strong(link(https://b.com/y)))、))'
  )
  expect(inline('见_https://example.com/a_。')).toBe(
    'root(paragraph(见_link(https://example.com/a)_。))'
  )
  expect(inline('**https://a.com/x&ast;&ast;（y）_https://b.com/z&lowbar;。')).toBe(
    'root(paragraph(**link(https://a.com/x)**（y）_link(https://b.com/z)_。))'
  )
})

it('ends a url before non-ascii glued to an ascii close paren', () => {
  // GFM only trims a balanced `)` at the very end of an autolink literal, so `)대로` kept both.
  expect(inline('총계 탭 시안(https://claude.ai/artifact/X7u2W9Fvkvu8WhiEnFKZeE)대로 구현할까요?')).toBe(
    'root(paragraph(총계 탭 시안(link(https://claude.ai/artifact/X7u2W9Fvkvu8WhiEnFKZeE))대로 구현할까요?))'
  )
  expect(inline('참고(https://example.com/page)입니다.')).toBe(
    'root(paragraph(참고(link(https://example.com/page))입니다.))'
  )
})

it('keeps a balanced paren inside a url and an ascii paren before ascii text', () => {
  expect(inline('https://en.wikipedia.org/wiki/Foo_(bar)')).toBe(
    'root(paragraph(link(https://en.wikipedia.org/wiki/Foo_(bar))))'
  )
  expect(inline('(https://example.com/path) next')).toBe(
    'root(paragraph((link(https://example.com/path)) next))'
  )
})

it('keeps the closing paren of a parenthesized url when non-ascii follows it', () => {
  // `・` stays inside a url on purpose (Wikipedia titles), so the paren guard is exercised with Hangul.
  expect(inline('https://en.wikipedia.org/wiki/Foo_(bar)대로 구현')).toBe(
    'root(paragraph(link(https://en.wikipedia.org/wiki/Foo_(bar))대로 구현))'
  )
  expect(inline('https://example.com/a_(b)이다')).toBe(
    'root(paragraph(link(https://example.com/a_(b))이다))'
  )
})

it('ends a parenthesized url before a single non-ascii character at the end of the text', () => {
  // The next character is absent at the end of the text, so the check has to be on the character after `)`.
  expect(inline('https://example.com/a_(b)한')).toBe(
    'root(paragraph(link(https://example.com/a_(b))한))'
  )
})

it('keeps a url title continuer glued to a parenthesized url', () => {
  // `・` continues a title, so `Foo_(bar)・baz` is one url even though a non-ascii character follows `)`.
  expect(inline('https://en.wikipedia.org/wiki/Foo_(bar)・baz')).toBe(
    'root(paragraph(link(https://en.wikipedia.org/wiki/Foo_(bar)・baz)))'
  )
})
