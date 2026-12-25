import remarkParse from 'remark-parse'
import { unified, type PluggableList } from 'unified'
import { expect, it } from 'vitest'
import { commentMarkdownParsePlugins } from './comment-markdown-parse-plugins'
import { doubleTildeStrikethrough } from './markdown/comment-markdown-remark-plugins'

type Node = { type: string; value?: string; url?: string; children?: Node[] }

function inline(markdown: string, plugins: PluggableList = commentMarkdownParsePlugins): string {
  const processor = unified().use(remarkParse).use(plugins)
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

it('pairs strikethrough around a bare url cut at CJK punctuation', () => {
  expect(inline('~~https://example.com/a~~。')).toBe(
    'root(paragraph(delete(link(https://example.com/a))。))'
  )
  expect(inline('~https://a.com/x~、')).toBe('root(paragraph(delete(link(https://a.com/x))、))')
  expect(inline('~~https://a.com/x~~')).toBe('root(paragraph(delete(link(https://a.com/x))))')
  expect(inline('~~https://a.com/x~~、~~https://b.com/y~~')).toBe(
    'root(paragraph(delete(link(https://a.com/x))、delete(link(https://b.com/y))))'
  )
  expect(inline('~https://a.com/x~、~https://b.com/y~')).toBe(
    'root(paragraph(delete(link(https://a.com/x))、delete(link(https://b.com/y))))'
  )
  expect(inline('*old*~~https://a.com/x~~。 _old_~~https://b.com/y~~、')).toBe(
    'root(paragraph(emphasis(old)delete(link(https://a.com/x))。 emphasis(old)delete(link(https://b.com/y))、))'
  )
})

it('keeps single tildes as text around a cut url where only double tildes strike', () => {
  const plugins = [...commentMarkdownParsePlugins, doubleTildeStrikethrough]
  expect(inline('~https://a.com/x~、', plugins)).toBe('root(paragraph(~link(https://a.com/x)~、))')
  expect(inline('~~https://a.com/x~~。', plugins)).toBe(
    'root(paragraph(delete(link(https://a.com/x))。))'
  )
})

it('ends a bare url at a closing parenthesis glued to Korean prose', () => {
  expect(inline('시안(https://claude.ai/artifact/X7u2W9Fvkvu8WhiEnFKZeE)대로 구현')).toBe(
    'root(paragraph(시안(link(https://claude.ai/artifact/X7u2W9Fvkvu8WhiEnFKZeE))대로 구현))'
  )
  expect(inline('(https://en.wikipedia.org/wiki/Foo_(bar))대로')).toBe(
    'root(paragraph((link(https://en.wikipedia.org/wiki/Foo_(bar)))대로))'
  )
  expect(inline('https://namu.wiki/w/(여자)아이들 참고')).toBe(
    'root(paragraph(link(https://namu.wiki/w/(여자)아이들) 참고))'
  )
})

it('ends a bare url before CJK prose glued to it', () => {
  expect(inline('查看 https://example.com这是中文说明')).toBe(
    'root(paragraph(查看 link(https://example.com)这是中文说明))'
  )
  expect(inline('查看 https://example.com/docs这是网址后面的中文说明')).toBe(
    'root(paragraph(查看 link(https://example.com/docs)这是网址后面的中文说明))'
  )
  expect(inline('https://a.com/x中文 see https://b.com/y中文')).toBe(
    'root(paragraph(link(https://a.com/x)中文 see link(https://b.com/y)中文))'
  )
  expect(inline('https://a.com中文https://b.com/y中文')).toBe(
    'root(paragraph(link(https://a.com)中文link(https://b.com/y)中文))'
  )
  expect(inline('https://a.com中文www.b.com/y中文')).toBe(
    'root(paragraph(link(https://a.com)中文link(http://www.b.com/y)中文))'
  )
  expect(inline('"https://a.com/x中文"和"https://b.com/y中文"')).toBe(
    'root(paragraph("link(https://a.com/x)中文"和"link(https://b.com/y)中文"))'
  )
  expect(inline('*https://a.com/x*看**https://b.com/y?q=1**查看v1.0')).toBe(
    'root(paragraph(emphasis(link(https://a.com/x))看strong(link(https://b.com/y?q=1))查看v1.0))'
  )
  expect(inline('**https://a.com**和**https://b.com**')).toBe(
    'root(paragraph(strong(link(https://a.com))和strong(link(https://b.com))))'
  )
  expect(inline('***www.a.com/x***看 **https://b.com/x?**看')).toBe(
    'root(paragraph(emphasis(strong(link(http://www.a.com/x)))看 **link(https://b.com/x)?**看))'
  )
  expect(inline('https://a.com/**/x中文 https://a.com/?q=*中文&p=1')).toBe(
    'root(paragraph(link(https://a.com/**/x)中文 link(https://a.com/?q=*中文&p=1)))'
  )
  expect(inline('[标题](https://example.com/docs中文) <https://example.com/docs中文>')).toBe(
    'root(paragraph(link(https://example.com/docs中文) link(https://example.com/docs中文)))'
  )
})
