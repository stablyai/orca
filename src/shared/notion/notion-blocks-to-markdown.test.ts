import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import remarkParse from 'remark-parse'
import { unified } from 'unified'
import { describe, expect, it } from 'vitest'
import { notionBlocksToMarkdown, type NotionBlock } from './notion-blocks-to-markdown'

type Node = { type: string; value?: string; url?: string; children?: Node[] }

const parse = (markdown: string): Node =>
  unified().use(remarkParse).use(remarkGfm).use(remarkMath).parse(markdown) as unknown as Node
const nodes = (node: Node): Node[] => [node, ...(node.children ?? []).flatMap(nodes)]
const shownText = (node: Node): string =>
  nodes(node)
    .map((child) => (child.type === 'break' ? '\n' : (child.value ?? '')))
    .join('')

const rich = (content: string, annotations = {}, href: string | null = null) => ({
  type: 'text',
  plain_text: content,
  annotations,
  href
})
const block = (type: string, payload: object = {}, children?: NotionBlock[]): NotionBlock => ({
  type,
  [type]: payload,
  children
})
const say = (type: string, content: string, children?: NotionBlock[]): NotionBlock =>
  block(type, { rich_text: [rich(content)] }, children)

describe('notionBlocksToMarkdown', () => {
  it('converts headings, annotations, nested lists, quotes, code and tables', () => {
    const markdown = notionBlocksToMarkdown([
      say('heading_2', 'Plan'),
      block('paragraph', {
        rich_text: [
          rich('bold ', { bold: true }),
          rich('and '),
          rich('gone', { italic: true, strikethrough: true }),
          rich(' docs', {}, 'https://example.com/a (b)')
        ]
      }),
      say('bulleted_list_item', 'one', [say('numbered_list_item', 'sub')]),
      block('to_do', { checked: true, rich_text: [rich('done')] }),
      block('callout', { icon: { emoji: '💡' }, rich_text: [rich('tip')] }, [
        say('paragraph', 'more')
      ]),
      block('code', { language: 'typescript', rich_text: [rich('a ``` b')] }),
      block('table', { has_column_header: true }, [
        block('table_row', { cells: [[rich('K')], [rich('V')]] }),
        block('table_row', { cells: [[rich('a|b')], [rich('c|d', { code: true })]] })
      ]),
      block('image', { file: { url: 'https://example.com/x.png' }, caption: [] }),
      block('mystery_widget')
    ])
    expect(markdown).toBe(
      [
        '## Plan',
        '**bold** and ~~*gone*~~ [docs](https://example.com/a%20%28b%29)',
        '- one\n  1. sub\n- [x] done',
        '> 💡 tip\n>\n> more',
        '````typescript\na ``` b\n````',
        '| K | V |\n| --- | --- |\n| a\\|b | `c\\|d` |',
        '[Image](https://example.com/x.png)',
        '*Unsupported Notion block: mystery\\_widget*'
      ].join('\n\n')
    )
  })

  it.each([
    '<img src=x onerror=alert(1)>',
    '[x](javascript:alert(1))',
    '![x](p.png)',
    '# heading',
    '> quote',
    '- item',
    '+ item',
    '1. item',
    '2) item',
    'title\n===',
    'title\n---',
    '    indented',
    '```\nfence',
    '~~~',
    '| a |\n| - |',
    ':--',
    '<javascript:alert(1)>',
    '&lt;b&gt; *a* _b_ `c` $d$ \\'
  ])('shows page text %j literally', (content) => {
    const tree = parse(notionBlocksToMarkdown([say('paragraph', content)]))
    expect(tree.children?.map((node) => node.type)).toEqual(['paragraph'])
    expect(new Set(nodes(tree).map((node) => node.type))).toEqual(
      new Set(
        content.includes('\n')
          ? ['root', 'paragraph', 'text', 'break']
          : ['root', 'paragraph', 'text']
      )
    )
    expect(shownText(tree)).toBe(content.trimStart())
  })

  it('keeps bare URLs intact when linking them', () => {
    const tree = parse(
      notionBlocksToMarkdown([say('paragraph', 'see https://example.com/a_b?c=1&d=$2#e.')])
    )
    expect(nodes(tree).find((node) => node.type === 'link')?.url).toBe(
      'https://example.com/a_b?c=1&d=$2#e'
    )
    expect(shownText(tree)).toBe('see https://example.com/a_b?c=1&d=$2#e.')
  })

  it('never links or embeds an unsafe URL', () => {
    const hrefs = [
      'javascript:alert(1)',
      ' JaVaScRiPt:alert(1)',
      'data:text/html,x',
      'file:///etc',
      '/x'
    ]
    const markdown = notionBlocksToMarkdown(
      hrefs.flatMap((url) => [
        block('paragraph', { rich_text: [rich('click', {}, url)] }),
        block('bookmark', { url }),
        block('image', { external: { url }, caption: [] })
      ])
    )
    expect(nodes(parse(markdown)).filter((node) => node.url !== undefined)).toEqual([])
  })

  it('keeps code content inside its code node', () => {
    const code = '```\n</script>\n~~~'
    const tree = parse(
      notionBlocksToMarkdown([
        say('bulleted_list_item', 'x', [
          block('code', { language: 'js\n<b>', rich_text: [rich(code)] })
        ])
      ])
    )
    expect(nodes(tree).find((node) => node.type === 'code')?.value).toBe(code)
    expect(nodes(tree).some((node) => node.type === 'html')).toBe(false)
  })
})
