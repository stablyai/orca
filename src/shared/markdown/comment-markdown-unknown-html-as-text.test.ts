import { describe, expect, it } from 'vitest'
import {
  htmlRendersAsText,
  remarkUnknownHtmlAsText
} from './comment-markdown-unknown-html-as-text'

const ALLOWED_TAGS = new Set([
  'a',
  'br',
  'code',
  'details',
  'div',
  'hr',
  'img',
  'p',
  'span',
  'summary',
  'table'
])

type TestNode = {
  type: string
  value?: string
  children?: TestNode[]
}

function transformHtmlBlock(html: string): TestNode {
  const tree: TestNode = {
    type: 'root',
    children: [{ type: 'html', value: html }]
  }
  remarkUnknownHtmlAsText(ALLOWED_TAGS)()(tree)
  return tree.children![0]
}

// Regression: self-closing non-void allowed tags inside mixed HTML blocks were left unescaped
// and parsed by HTML5 as unclosed opening tags, swallowing or dropping following chat content.
describe('remarkUnknownHtmlAsText', () => {
  it('escapes self-closing non-void allowed tags inside mixed HTML blocks', () => {
    expect(transformHtmlBlock('<div>Use <table/> and <code/> here.</div>')).toEqual({
      type: 'html',
      value: '<div>Use &lt;table/&gt; and &lt;code/&gt; here.</div>'
    })

    expect(
      transformHtmlBlock('<details><summary>Tags</summary>\n<span/> after\n</details>')
    ).toEqual({
      type: 'html',
      value: '<details><summary>Tags</summary>\n&lt;span/&gt; after\n</details>'
    })

    expect(transformHtmlBlock('<!-- note -->\n<div/>')).toEqual({
      type: 'html',
      value: '<!-- note -->\n&lt;div/&gt;'
    })
  })

  it('keeps void tags, <p/>, and unquoted attribute slashes as HTML in mixed blocks', () => {
    expect(
      transformHtmlBlock('<div><a href=https://example.com/>link</a><br/><p/><table/></div>')
    ).toEqual({
      type: 'html',
      value: '<div><a href=https://example.com/>link</a><br/><p/>&lt;table/&gt;</div>'
    })
  })

  it('escapes both unknown tags and self-closing non-void allowed tags in mixed blocks', () => {
    expect(transformHtmlBlock('<div><CustomWidget/><table/></div>')).toEqual({
      type: 'html',
      value: '<div>&lt;CustomWidget/&gt;&lt;table/&gt;</div>'
    })
  })

  it('treats standalone self-closing non-void allowed tags as text-only', () => {
    expect(htmlRendersAsText('<table/>', ALLOWED_TAGS)).toBe(true)
    expect(htmlRendersAsText('<div><table/></div>', ALLOWED_TAGS)).toBe(false)
    expect(transformHtmlBlock('<table/>')).toEqual({
      type: 'paragraph',
      children: [{ type: 'text', value: '<table/>' }]
    })
  })
})
