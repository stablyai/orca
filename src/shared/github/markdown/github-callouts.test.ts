import type { Blockquote } from 'mdast'
import remarkParse from 'remark-parse'
import { unified } from 'unified'
import { expect, it } from 'vitest'
import { forEachGitHubCallout, type GitHubCalloutKind } from './github-callouts'

function parseCallout(markdown: string): {
  kind: GitHubCalloutKind | null
  quote: Blockquote | undefined
} {
  const tree = unified().use(remarkParse).parse(markdown)
  let kind: GitHubCalloutKind | null = null
  forEachGitHubCallout(tree, (_quote, detected) => {
    kind = detected
  })
  const first = tree.children[0]
  return { kind, quote: first?.type === 'blockquote' ? first : undefined }
}

it.each([
  ['two trailing spaces (hard break)', '> [!NOTE]  \n> Body', 'note'],
  ['a backslash hard break', '> [!WARNING]\\\n> Body', 'warning']
])('recognizes a callout marker followed by %s', (_case, markdown, kind) => {
  const result = parseCallout(markdown)
  expect(result.kind).toBe(kind)
  expect(result.quote?.children).toMatchObject([
    { type: 'paragraph', children: [{ type: 'text', value: 'Body' }] }
  ])
})

it('reads the marker past a leading HTML comment line, keeping the comment', () => {
  const result = parseCallout('> <!-- c -->\n> [!NOTE]\n> Body')
  expect(result.kind).toBe('note')
  expect(result.quote?.children).toMatchObject([
    { type: 'html', value: '<!-- c -->' },
    { type: 'paragraph', children: [{ type: 'text', value: 'Body' }] }
  ])
})

it.each([
  ['a space before a backslash hard break on the marker line', '> [!NOTE] \\\n> Body'],
  [
    'a marker inside a list item',
    '- Quoted instructions\n\n  > [!WARNING]\n  > Check the release notes.'
  ],
  ['a marker inside another quote', '> Quoted instructions\n>\n> > [!NOTE]\n> > Body'],
  ['inline text on the marker line', '> [!NOTE] aside'],
  ['inline formatting after a space on the marker line', '> [!NOTE] *aside*'],
  ['inline formatting on the marker line', '> [!NOTE]*aside*'],
  ['an HTML comment before the marker', '> <!-- c -->[!NOTE]\n> Body'],
  ['a <b> line above the marker', '> <b>\n> [!NOTE]\n> Body'],
  ['a <br> line above the marker', '> <br>\n> [!NOTE]\n> Body']
])('keeps a quote with %s a plain quote', (_case, markdown) => {
  expect(parseCallout(markdown).kind).toBeNull()
})
