import type { InlineMath } from 'mdast-util-math'
import remarkParse from 'remark-parse'
import { unified } from 'unified'
import { visit } from 'unist-util-visit'
import { describe, expect, it } from 'vitest'
import { chatMarkdownRemarkPlugins } from './chat-markdown-pipeline'

function chatMarkdown(source: string) {
  const processor = unified().use(remarkParse).use(chatMarkdownRemarkPlugins)
  return processor.runSync(processor.parse(source), source)
}

function inlineMath(source: string): string[] {
  const found: string[] = []
  visit(chatMarkdown(source), 'inlineMath', (node: InlineMath) => {
    found.push(node.value)
  })
  return found
}

describe('chat flow math after a rejected closer', () => {
  it('keeps consecutive brackets in the paragraph before a later display block', () => {
    expect(chatMarkdown('\\[ a\n\\[ b\n\\] x\n\n\\[ c\n\\]')).toMatchObject({
      children: [
        {
          type: 'paragraph',
          children: [
            { type: 'inlineMath', value: 'a\n\\[ b' },
            { type: 'text', value: ' x' }
          ]
        },
        { type: 'inlineMath', value: 'c', data: { hName: 'div', mathComplete: true } }
      ]
    })
  })

  it('lets a different dollar run or the rejected dollar closer start a display block', () => {
    expect(chatMarkdown('$$\n$$$\n$$ x\n$$$')).toMatchObject({
      children: [
        { type: 'paragraph' },
        { type: 'inlineMath', value: '$$ x', data: { hName: 'div', mathComplete: true } }
      ]
    })
    expect(chatMarkdown('$$\n$$ x\n$$')).toMatchObject({
      children: [
        { type: 'paragraph' },
        { type: 'inlineMath', value: 'x', data: { hName: 'div', mathComplete: true } }
      ]
    })
  })

  it('leaves earlier brackets as text and parses a later display block', () => {
    expect(chatMarkdown('\\[ a\n\n\\[ b\n\n\\] x\n\n\\[ c\n\\]')).toMatchObject({
      children: [
        { type: 'paragraph', children: [{ type: 'text', value: '[ a' }] },
        { type: 'paragraph', children: [{ type: 'text', value: '[ b' }] },
        { type: 'paragraph', children: [{ type: 'text', value: '] x' }] },
        { type: 'inlineMath', value: 'c', data: { hName: 'div', mathComplete: true } }
      ]
    })
  })

  it('keeps rejected and unfinished math inside their blockquote boundaries', () => {
    expect(chatMarkdown('> \\[ a\n> \\[ b\n> \\] x\n\n\\[ c\n\\]')).toMatchObject({
      children: [
        { type: 'blockquote', children: [{ type: 'paragraph' }] },
        { type: 'inlineMath', value: 'c', data: { mathComplete: true } }
      ]
    })
    expect(chatMarkdown('> \\[ a\n> \\[ b\nlazy\n\\] x')).toMatchObject({
      children: [
        {
          type: 'blockquote',
          children: [{ type: 'inlineMath', value: '\\[ a\n\\[ b', data: { mathComplete: false } }]
        },
        { type: 'paragraph', children: [{ value: 'lazy' }, { type: 'break' }, { value: '] x' }] }
      ]
    })
  })
})

describe('chat inline math dollar delimiters', () => {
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
    ['It costs $5 ($x$ units).', ['x']],
    // A closer after `./(` before a name is a route parameter, not the end of math.
    [
      'Updated [users.$userId.tsx:42](file:///app/routes/users.$userId.tsx#L42) and routes/$slug.tsx with $x/y$.',
      ['x/y']
    ],
    ['[($locale).products.$handle.tsx](file:///app/routes/($locale).products.$handle.tsx)', []],
    ['the $n$th root of $z$kg', ['n', 'z']],
    [
      'Ví dụ: đơn 100$, khách trả toàn bộ bằng thẻ, không dùng credit. Admin tạo credit memo hoàn 100$.',
      []
    ],
    ['2$(x)$', ['(x)']],
    [String.raw`3$\pi$, 4$\pi$`, [String.raw`\pi`, String.raw`\pi`]]
  ])('%s', (source, expected) => {
    expect(inlineMath(source)).toEqual(expected)
  })
})
