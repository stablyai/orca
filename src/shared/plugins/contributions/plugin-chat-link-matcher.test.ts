import { afterEach, describe, expect, it, vi } from 'vitest'
import { unified } from 'unified'
import remarkParse from 'remark-parse'
import remarkGfm from 'remark-gfm'
import { compilePluginChatLink, markPluginChatLinks } from './plugin-chat-link-matcher'

type Node = { type: string; value?: string; children?: Node[] }

function linkedTexts(markdown: string, budget?: { left: number; until: number }): string[] {
  const tree: Node = unified().use(remarkParse).use(remarkGfm).parse(markdown)
  markPluginChatLinks(tree, [compilePluginChatLink('acme.coord', 'question', 'Q\\d{1,5}')!], budget)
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
  afterEach(() => {
    vi.restoreAllMocks()
  })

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

  it('finds matches at every position of a long text node, once each', () => {
    const words = Array.from({ length: 400 }, (_, i) => (i % 7 === 0 ? `Q${i}` : 'lorem'))
    const expected = words.filter((word) => word.startsWith('Q'))
    expect(linkedTexts(words.join(' '))).toEqual(expected)
    // Starts two characters before the first scan window ends and runs past it.
    expect(linkedTexts(`${'x '.repeat(511)}Q12345 XQ6`)).toEqual(['Q12345'])
  })

  it('stops inside a long text node once the block runs out of time', () => {
    let clock = 0
    vi.spyOn(performance, 'now').mockImplementation(() => clock++)
    const markdown = `Q1 ${'lorem '.repeat(5_000)}Q2`
    expect(linkedTexts(markdown, { left: 100, until: 4 })).toEqual(['Q1'])
  })

  it('does not let a match begun before a scan window eat the one inside it', () => {
    const tree: Node = {
      type: 'root',
      children: [{ type: 'text', value: `${' '.repeat(1021)}xa Q` }]
    }
    markPluginChatLinks(tree, [compilePluginChatLink('acme.coord', 'q', '(?:a )?Q')!])
    expect(tree.children?.some((node) => node.type === 'pluginChatLink')).toBe(true)
  })
})
