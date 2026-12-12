import type { RootContent } from 'mdast'
import remarkParse from 'remark-parse'
import { unified } from 'unified'
import { expect, it } from 'vitest'
import { linkGitHubReferences } from './github-reference-links'

type Node = { type: string; value?: string; url?: string; children?: Node[] }

const ACME = { owner: 'acme', repo: 'widgets' }
const INLINE_CODE = { linkInlineCode: true }

function parse(markdown: string): Node {
  return unified().use(remarkParse).parse(markdown)
}

/** Each code span with the URLs of the links around it, outermost first. */
function codeSpanLinks(node: Node, links: string[] = []): [string, string[]][] {
  if (node.type === 'inlineCode') {
    return [[node.value ?? '', links]]
  }
  const inner = node.type === 'link' ? [...links, node.url ?? ''] : links
  return (node.children ?? []).flatMap((child) => codeSpanLinks(child, inner))
}

function linkedParagraph(markdown: string): RootContent | undefined {
  const tree = unified().use(remarkParse).parse(markdown)
  linkGitHubReferences(tree, { owner: 'acme', repo: 'widgets' })
  return tree.children[0]
}

it('keeps the author target of a reference-style link', () => {
  expect(linkedParagraph('[#123]\n\n[#123]: https://example.com/target')).toMatchObject({
    type: 'paragraph',
    children: [
      {
        type: 'linkReference',
        identifier: '#123',
        children: [{ type: 'text', value: '#123' }]
      }
    ]
  })
})

it('skips embedded numeric ranges, fractions, decimals, and prefixed hashes', () => {
  expect(
    linkedParagraph(
      'rows #316..#320 and #316...#320 and #1..5 and #1/2 and #1.5 and ##12 and #123#456 and &amp;#39;'
    )
  ).toMatchObject({
    type: 'paragraph',
    children: [
      {
        type: 'text',
        value:
          'rows #316..#320 and #316...#320 and #1..5 and #1/2 and #1.5 and ##12 and #123#456 and &#39;'
      }
    ]
  })
})

it('links standalone references with sentence punctuation and issue separators', () => {
  const paragraph = linkedParagraph(
    'See #42, (#7), #99., #100..., #123: note, #42-related, #5/#6, and acme/other#8.'
  )
  expect(paragraph?.type).toBe('paragraph')
  const links =
    paragraph?.type === 'paragraph'
      ? paragraph.children.flatMap((child) => {
          const first = child.type === 'link' ? child.children[0] : undefined
          return child.type === 'link' && first?.type === 'text' ? [[first.value, child.url]] : []
        })
      : []

  expect(links).toEqual([
    ['#42', 'https://github.com/acme/widgets/issues/42'],
    ['#7', 'https://github.com/acme/widgets/issues/7'],
    ['#99', 'https://github.com/acme/widgets/issues/99'],
    ['#100', 'https://github.com/acme/widgets/issues/100'],
    ['#123', 'https://github.com/acme/widgets/issues/123'],
    ['#42', 'https://github.com/acme/widgets/issues/42'],
    ['#5', 'https://github.com/acme/widgets/issues/5'],
    ['acme/other#8', 'https://github.com/acme/other/issues/8']
  ])
})

it('keeps code spans as code unless inline code is asked for', () => {
  const tree = parse('PR `#58096` and `stablyai/orca#58096`')
  linkGitHubReferences(tree, ACME)
  expect(codeSpanLinks(tree)).toEqual([
    ['#58096', []],
    ['stablyai/orca#58096', []]
  ])
})

it('links a code span that is exactly one issue reference, once', () => {
  const tree = parse('PR `#58096`, `  #7  `, **`stablyai/orca#58096`** and _`#42`_')
  linkGitHubReferences(tree, ACME, INLINE_CODE)
  linkGitHubReferences(tree, ACME, INLINE_CODE)
  expect(codeSpanLinks(tree)).toEqual([
    ['#58096', ['https://github.com/acme/widgets/issues/58096']],
    [' #7 ', ['https://github.com/acme/widgets/issues/7']],
    ['stablyai/orca#58096', ['https://github.com/stablyai/orca/issues/58096']],
    ['#42', ['https://github.com/acme/widgets/issues/42']]
  ])

  const noRepo = parse('`stablyai/orca#58096` and `#58096`')
  linkGitHubReferences(noRepo, null, INLINE_CODE)
  expect(codeSpanLinks(noRepo)).toEqual([
    ['stablyai/orca#58096', ['https://github.com/stablyai/orca/issues/58096']],
    ['#58096', []]
  ])
})

it('keeps code spans, fences, and authored links that are not one bare reference', () => {
  const spans = [
    'git show #58096',
    'PR #58096',
    '#58096.',
    '#58096..#58099',
    '##58096',
    '#012',
    '#000000',
    '#1e293b',
    './foo#58096',
    'a/b/c#58096'
  ]
  const tree = parse(
    [
      spans.map((span) => `\`${span}\``).join(' '),
      '```\n#58096\n```',
      '[`#58096`](https://example.com) [`#58096`][ref]',
      '[ref]: https://example.com/ref'
    ].join('\n\n')
  )
  linkGitHubReferences(tree, ACME, INLINE_CODE)
  expect(codeSpanLinks(tree)).toEqual([
    ...spans.map((span) => [span, []]),
    ['#58096', ['https://example.com']],
    ['#58096', []]
  ])
  expect(tree.children?.[1]).toMatchObject({ type: 'code', value: '#58096' })
})
