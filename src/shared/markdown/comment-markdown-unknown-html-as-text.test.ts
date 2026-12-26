import type { Nodes } from 'hast'
import remarkParse from 'remark-parse'
import remarkRehype from 'remark-rehype'
import { unified } from 'unified'
import { expect, it } from 'vitest'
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

it('shows allowed tags that prose names as text and keeps real elements', () => {
  expect({
    unpaired: render('change the <h1> to <h2>, a closing </div>, if a<b and c>d'),
    unpairedBlock: render('<div> vs <section>: which?'),
    undrawableVoids: render('the <Input />, <input type="email"> and <img class="x">'),
    overlapping: render('<b><i>x</b></i> y'),
    optionalClosers: render('x <ul><li>1<li>2</ul>'),
    closedInLaterBlock: render('<details><summary>a</summary>\n\nb</details>\n\nc')
  }).toEqual({
    unpaired: '<p>change the &lt;h1> to &lt;h2>, a closing &lt;/div>, if a&lt;b and c>d</p>',
    unpairedBlock: '<p>&lt;div> vs &lt;section>: which?</p>',
    undrawableVoids: '<p>the &lt;Input />, &lt;input type="email"> and &lt;img class="x"></p>',
    overlapping: '<p><b><i>x</i></b> y</p>',
    optionalClosers: '<p>x </p><ul><li>1</li><li>2</li></ul><p></p>',
    closedInLaterBlock: '<details><summary>a</summary>\n<p>b</p></details><p></p>\n<p>c</p>'
  })
})
