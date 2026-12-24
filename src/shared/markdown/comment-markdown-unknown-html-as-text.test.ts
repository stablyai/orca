import type { Nodes } from 'hast'
import remarkParse from 'remark-parse'
import remarkRehype from 'remark-rehype'
import { unified } from 'unified'
import { describe, expect, it } from 'vitest'
import { chatMarkdownRemarkPlugins, commentMarkdownRehypePlugins } from './chat-markdown-pipeline'

const processor = unified()
  .use(remarkParse)
  .use(chatMarkdownRemarkPlugins)
  .use(remarkRehype, { allowDangerousHtml: true })
  .use(commentMarkdownRehypePlugins)

// Element names only, text with `<` escaped, so literal tags and real elements differ.
function shape(node: Nodes): string {
  if (node.type === 'text') {
    return node.value.replace(/</g, '&lt;')
  }
  if (!('children' in node)) {
    return ''
  }
  const inner = node.children.map((child) => shape(child)).join('')
  return node.type === 'element' ? `<${node.tagName}>${inner}</${node.tagName}>` : inner
}

function render(markdown: string): string {
  return shape(processor.runSync(processor.parse(markdown)))
}

describe('chat markdown self-closing allowed HTML (orca#76345)', () => {
  it('shows self-closing non-void allowed tags as text and keeps real elements', () => {
    expect({
      inline: render('x <div class="a b/20" /> y'),
      booleanAttribute: render('x <div hidden/> y'),
      alone: render('<div class="a" />'),
      cellAlone: render('<td class="a" />'),
      mixed: render('<table><tr><td/><td>x</td></tr></table>'),
      unquotedSlashValue: render('<a href=https://example.com/>link</a>'),
      voids: render('a<br/>b <input type="checkbox" disabled />')
    }).toEqual({
      inline: '<p>x &lt;div class="a b/20" /> y</p>',
      booleanAttribute: '<p>x &lt;div hidden/> y</p>',
      alone: '<p>&lt;div class="a" /></p>',
      cellAlone: '<p>&lt;td class="a" /></p>',
      mixed: '<table><tbody><tr><td></td><td>x</td></tr></tbody></table>',
      unquotedSlashValue: '<p><a>link</a></p>',
      voids: '<p>a<br></br>b <input></input></p>'
    })
  })
})
