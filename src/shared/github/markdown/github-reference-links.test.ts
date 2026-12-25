import type { Root, RootContent } from 'mdast'
import remarkParse from 'remark-parse'
import { unified } from 'unified'
import { describe, expect, it } from 'vitest'
import { linkGitHubReferences } from './github-reference-links'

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

describe('marking the bare references it linked', () => {
  const MIXED =
    '#42 acme/widgets#42 [#42](https://github.com/acme/widgets/issues/42) [#42][ref] ' +
    '<a href="https://example.com">#42 **#42**</a> *#7*\n\n[ref]: https://example.com/ref'

  type Link = { label: string; url: string; marker: unknown }

  function links(defaultRepo: { owner: string; repo: string } | null, markdown = MIXED): Link[] {
    const tree = unified().use(remarkParse).parse(markdown)
    linkGitHubReferences(tree, defaultRepo)
    const found: Link[] = []
    const walk = (node: Root | RootContent): void => {
      if (node.type === 'link') {
        const [label] = node.children
        const data: { hProperties?: Record<string, unknown> } = node.data ?? {}
        found.push({
          label: label?.type === 'text' ? label.value : '',
          url: node.url,
          marker: data.hProperties?.dataGithubRef
        })
      } else if ('children' in node) {
        node.children.forEach(walk)
      }
    }
    walk(tree)
    return found
  }

  it('marks only bare references outside authored links, and without a repo links only qualified ones', () => {
    const url = 'https://github.com/acme/widgets/issues/42'
    expect(links({ owner: 'acme', repo: 'widgets' })).toEqual([
      { label: '#42', url, marker: 'bare' },
      { label: 'acme/widgets#42', url, marker: undefined },
      { label: '#42', url, marker: undefined },
      { label: '#42', url, marker: undefined },
      { label: '#42', url, marker: undefined },
      { label: '#7', url: 'https://github.com/acme/widgets/issues/7', marker: 'bare' }
    ])
    expect(links(null)).toEqual([
      { label: 'acme/widgets#42', url, marker: undefined },
      { label: '#42', url, marker: undefined }
    ])
  })

  it.each([
    ['<span title="<a>">#123</span> #456', ['bare', 'bare']],
    ['Here <a href="https://a.com">#123 <!-- </a> --> **#456**</a>', [undefined, undefined]],
    ['Here <a href="https://a.com"/>#123 **#456**</a> #789', [undefined, undefined, 'bare']]
  ])('reads only real anchor tags in %s', (markdown, markers) => {
    const found = links({ owner: 'acme', repo: 'widgets' }, markdown)
    expect(found.map((link) => link.marker)).toEqual(markers)
  })
})
