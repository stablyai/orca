import remarkParse from 'remark-parse'
import { unified } from 'unified'
import { expect, it } from 'vitest'
import { chatMarkdownRemarkPlugins } from '../../../markdown/chat-markdown-pipeline'
import { planDocumentChecklist, planStepLabelMarkdown } from './native-chat-plan-checklist'

const processor = unified().use(remarkParse).use(chatMarkdownRemarkPlugins)

function parse(markdown: string): { children: unknown[] } {
  const tree = processor.runSync(processor.parse(markdown))
  return JSON.parse(JSON.stringify(tree, (key, value) => (key === 'position' ? undefined : value)))
}

function plainText(node: unknown): string {
  if (typeof node !== 'object' || node === null) {
    return ''
  }
  if ('value' in node && typeof node.value === 'string') {
    return node.value
  }
  return 'children' in node && Array.isArray(node.children)
    ? node.children.map(plainText).join('')
    : ''
}

it('reads an ACP plan document as its checklist and leaves a prose plan as markdown', () => {
  expect(planDocumentChecklist('- [x] Plan\n- [~] Build\n- [ ] Ship')).toEqual({
    tasks: [
      { content: 'Plan', status: 'completed' },
      { content: 'Build', status: 'in_progress' },
      { content: 'Ship', status: 'pending' }
    ]
  })
  expect(planDocumentChecklist('# Plan\n\n- [ ] Build')).toBeNull()
})

it('parses a step label alone as the paragraph it was inside its task item', () => {
  const blockStarts = [
    '1. Read',
    '2) x',
    '- a',
    '+ a',
    '# h',
    '> q',
    '---',
    '***',
    '```js',
    '~~~',
    '[ref]: http://x',
    '$$'
  ]
  for (const label of blockStarts) {
    const root = parse(planStepLabelMarkdown(label))
    expect(root).toMatchObject({ children: [{ type: 'paragraph' }] })
    expect(plainText(root)).toBe(label.trim())
  }
  for (const label of [
    '**Fix** it',
    '`foo.ts`: update',
    '[docs](http://x) read',
    '_em_ x',
    '<https://x.com> read',
    '$$x$$ y',
    '<code>a.ts</code>: update'
  ]) {
    expect(parse(`- [ ] ${label}`)).toEqual({
      type: 'root',
      children: [
        {
          type: 'list',
          ordered: false,
          start: null,
          spread: false,
          children: [
            {
              type: 'listItem',
              spread: false,
              checked: false,
              children: parse(planStepLabelMarkdown(label)).children
            }
          ]
        }
      ]
    })
  }
})

it('reads a checklist plan with CRLF line endings the same as one with LF', () => {
  expect(planDocumentChecklist('- [x] Plan\r\n- [~] Build\r\n- [ ] Ship')).toEqual({
    tasks: [
      { content: 'Plan', status: 'completed' },
      { content: 'Build', status: 'in_progress' },
      { content: 'Ship', status: 'pending' }
    ]
  })
})
