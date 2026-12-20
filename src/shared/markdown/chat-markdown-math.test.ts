import type { InlineMath } from 'mdast-util-math'
import remarkParse from 'remark-parse'
import { unified } from 'unified'
import { visit } from 'unist-util-visit'
import { describe, expect, it } from 'vitest'
import { chatMarkdownRemarkPlugins } from './chat-markdown-pipeline'

function inlineMath(source: string): string[] {
  const processor = unified().use(remarkParse).use(chatMarkdownRemarkPlugins)
  const found: string[] = []
  visit(processor.runSync(processor.parse(source)), 'inlineMath', (node: InlineMath) => {
    found.push(node.value)
  })
  return found
}

describe('chat inline math beside currency', () => {
  it.each([
    [
      String.raw`Verdict: Clean future process-intensification work (max KKT $4.3 \times 10^{-8}$, Li residual $1.5 \times 10^{-14}$ mol/L, heat $2.3 \times 10^{-9}$ MJ/h) — genuine ~$180/t upside`,
      [
        String.raw`4.3 \times 10^{-8}`,
        String.raw`1.5 \times 10^{-14}`,
        String.raw`2.3 \times 10^{-9}`
      ]
    ],
    [String.raw`$5 \text{a {b {c}} mol}$`, [String.raw`5 \text{a {b {c}} mol}`]],
    ['$5 mol x^2$', []],
    ['$5 for x_1 and ($y$)', ['y']],
    // A number-led body is a price when a bare word follows it or it is no finished expression.
    ['$2 + 2 = 4$', ['2 + 2 = 4']],
    ['$5!$', ['5!']],
    ['It costs $5 ($x$ units).', ['x']]
  ])('%s', (source, expected) => {
    expect(inlineMath(source)).toEqual(expected)
  })
})

describe('chat inline math beside `$` in filenames and links', () => {
  it.each([
    // One `$` per path: no closer exists, so the paths stay text.
    ['Updated src/routes/users.$userId.tsx and src/routes/posts.$postId.tsx.', []],
    // The two `$` sit across a link's `](`; the label and URL keep their file link.
    [
      'Updated [users.$userId.tsx:42](file:///Users/dev/my-app/src/routes/_authenticated/users.$userId.tsx#L42).',
      []
    ],
    // Word-glued closers are no math: `$x$y` has no boundary to close at.
    ['$x$y', []]
  ])('%s', (source, expected) => {
    expect(inlineMath(source)).toEqual(expected)
  })
})
