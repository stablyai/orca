import { describe, expect, it } from 'vitest'
import { unified } from 'unified'
import remarkParse from 'remark-parse'
import remarkGfm from 'remark-gfm'
import { compilePluginChatLink, markPluginChatLinks } from './plugin-chat-link-matcher'

type Node = { type: string; value?: string; children?: Node[] }

function linkedTexts(markdown: string): string[] {
  const tree = unified().use(remarkParse).use(remarkGfm).parse(markdown) as Node
  markPluginChatLinks(tree, [compilePluginChatLink('acme.coord', 'question', 'Q\\d{1,5}')!])
  const found: string[] = []
  const walk = (node: Node): void => {
    if (node.type === 'pluginChatLink') {
      found.push(node.children?.[0]?.value ?? '')
    }
    node.children?.forEach(walk)
  }
  walk(tree)
  return found
}

describe('markPluginChatLinks', () => {
  it('links whole-word matches in prose and tables, never in code, links or inside words', () => {
    const markdown = [
      'Your yes in Q112 and your answer to **Q106**.',
      '',
      '| item | why |',
      '| --- | --- |',
      '| M96 | Q7 |',
      '',
      'Not `Q5`, not [Q6](https://example.com), not XQ8 or Q9x.',
      '',
      '```',
      'Q10',
      '```'
    ].join('\n')
    expect(linkedTexts(markdown)).toEqual(['Q112', 'Q106', 'Q7'])
  })
})
