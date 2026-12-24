import type { Root } from 'mdast'
import remarkParse from 'remark-parse'
import { unified } from 'unified'
import type { Node } from 'unist'
import { describe, expect, it } from 'vitest'
import { commentMarkdownRemarkPlugins } from './comment-markdown-remark-plugins'
import { routeNativeChatHref } from '../native-chat/file-access/native-chat-href-routing'

function isMdastRoot(node: Node): node is Root {
  return node.type === 'root' && 'children' in node && Array.isArray(node.children)
}

function parseMarkdown(source: string): Root {
  const processor = unified().use(remarkParse).use(commentMarkdownRemarkPlugins)
  const tree = processor.runSync(processor.parse(source), source)
  if (!isMdastRoot(tree)) {
    throw new Error(`Expected mdast root, got ${tree.type}`)
  }
  return tree
}

describe('remarkSpacedFileDestinations', () => {
  it('parses bare local file images and links with spaces across POSIX, Windows, file URI, and balanced parens', () => {
    const macShot =
      '/Users/alice/Library/Application Support/orca/agy-sessions/run/scratch/shot (1).png'
    const winShot = 'C:\\Users\\Alice Smith\\AppData\\Local\\orca\\shot.png'
    const fileUri = 'file:///Users/alice/Library/Application Support/orca/report.md'
    const relative = 'docs/my folder/diagram.png'

    const tree = parseMarkdown(
      [
        `![Preview](${macShot})`,
        `![Windows](${winShot})`,
        `[Report **PDF**](${fileUri})`,
        `![Diagram](${relative})`,
        `[![Thumb](${macShot})](${macShot})`
      ].join('\n\n')
    )

    expect(tree.children).toMatchObject([
      { type: 'paragraph', children: [{ type: 'image', url: macShot, alt: 'Preview' }] },
      { type: 'paragraph', children: [{ type: 'image', url: winShot, alt: 'Windows' }] },
      {
        type: 'paragraph',
        children: [
          {
            type: 'link',
            url: fileUri,
            children: [
              { type: 'text', value: 'Report ' },
              { type: 'strong', children: [{ type: 'text', value: 'PDF' }] }
            ]
          }
        ]
      },
      { type: 'paragraph', children: [{ type: 'image', url: relative, alt: 'Diagram' }] },
      {
        type: 'paragraph',
        children: [
          {
            type: 'link',
            url: macShot,
            children: [{ type: 'image', url: macShot, alt: 'Thumb' }]
          }
        ]
      }
    ])
  })

  it('preserves standard CommonMark titles, code spans, code blocks, and non-path prose', () => {
    const tree = parseMarkdown(
      [
        '![Title](/path/no-space.png "My Title")',
        '`![Inline](/Users/alice/Application Support/shot.png)`',
        '[note](foo bar baz)',
        '[protocol](https://example.com/a b.png)',
        '```\n![Fenced](/Users/alice/Application Support/shot.png)\n```'
      ].join('\n\n')
    )

    expect(tree.children[0]).toMatchObject({
      type: 'paragraph',
      children: [{ type: 'image', url: '/path/no-space.png', alt: 'Title', title: 'My Title' }]
    })
    expect(tree.children[1]).toMatchObject({
      type: 'paragraph',
      children: [
        { type: 'inlineCode', value: '![Inline](/Users/alice/Application Support/shot.png)' }
      ]
    })
    expect(tree.children[2]).toMatchObject({
      type: 'paragraph',
      children: [{ type: 'text', value: '[note](foo bar baz)' }]
    })
    expect(tree.children[3]).toMatchObject({
      type: 'paragraph',
      children: [
        { type: 'text', value: '[protocol](' },
        { type: 'link', url: 'https://example.com/a' },
        { type: 'text', value: ' b.png)' }
      ]
    })
    expect(tree.children[4]).toMatchObject({
      type: 'code',
      value: '![Fenced](/Users/alice/Application Support/shot.png)'
    })
  })

  it('routes percent-encoded Windows paths from markdown-it back to literal Windows paths', () => {
    expect(routeNativeChatHref('C:%5CUsers%5CAlice%20Smith%5Cshot.png')).toEqual({
      kind: 'file',
      pathText: 'C:\\Users\\Alice Smith\\shot.png',
      line: null,
      column: null
    })
  })
})
