import type { RootContent } from 'mdast'
import remarkParse from 'remark-parse'
import { unified } from 'unified'
import { expect, it } from 'vitest'
import { linkGitHubReferences, remarkMarkEscapedGitHubReferences } from './github-reference-links'

type Node = { type: string; value?: string; children?: Node[] }

function parseMarked(markdown: string) {
  const processor = unified().use(remarkParse).use(remarkMarkEscapedGitHubReferences)
  return processor.runSync(processor.parse(markdown))
}

function linkedParagraph(markdown: string): RootContent | undefined {
  const tree = parseMarked(markdown)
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

const issueLink = (label: string, number: number): unknown => ({
  type: 'link',
  url: `https://github.com/acme/widgets/issues/${number}`,
  title: null,
  children: [{ type: 'text', value: label }]
})

it('keeps an escaped reference as text', () => {
  expect(linkedParagraph('row \\#1 here')).toMatchObject({
    type: 'paragraph',
    children: [{ type: 'text', value: 'row #1 here' }]
  })
})

it('still links the unescaped reference beside an escaped one', () => {
  expect(linkedParagraph('a \\#1 then #2')).toMatchObject({
    type: 'paragraph',
    children: [{ type: 'text', value: 'a #1 then ' }, issueLink('#2', 2)]
  })
})

it('reads an even run of backslashes as a plain escape before the reference', () => {
  expect(linkedParagraph('\\\\#3')).toMatchObject({
    type: 'paragraph',
    children: [{ type: 'text', value: '\\' }, issueLink('#3', 3)]
  })
})

it('links references again once an entity before them shifts the text off its source offsets', () => {
  const markdown = 'a &amp; b #4'
  expect(linkedParagraph(markdown)).toMatchObject({
    type: 'paragraph',
    children: [{ type: 'text', value: 'a & b ' }, issueLink('#4', 4)]
  })
})

it('decides escaping at the hash, so an escape before the owner still links', () => {
  expect(linkedParagraph('\\acme/widgets#1')).toMatchObject({
    type: 'paragraph',
    children: [{ type: 'text', value: '\\' }, issueLink('acme/widgets#1', 1)]
  })
})

it('keeps a qualified reference escaped when the backslash sits on its hash', () => {
  expect(linkedParagraph('acme/widgets\\#1')).toMatchObject({
    type: 'paragraph',
    children: [{ type: 'text', value: 'acme/widgets#1' }]
  })
})

it('leaves a Windows path in front of an escaped reference as written', () => {
  expect(linkedParagraph('C:\\x\\stablyai/orca\\#7')).toMatchObject({
    type: 'paragraph',
    children: [{ type: 'text', value: 'C:\\x\\stablyai/orca#7' }]
  })
})

it('keeps the escape through text a mention pass rebuilt without positions', () => {
  const markdown = 'row \\#1 and #2'
  const tree = parseMarked(markdown)
  // Mimic the mention pass: split the paragraph text into fresh nodes that carry no position.
  const paragraph: Node = tree.children[0]
  paragraph.children = (paragraph.children ?? []).flatMap((child) => {
    if (child.type !== 'text' || child.value === undefined) {
      return [child]
    }
    return child.value
      .split(/( and )/)
      .filter((part) => part.length > 0)
      .map((part) => ({ type: 'text', value: part }))
  })
  linkGitHubReferences(tree, { owner: 'acme', repo: 'widgets' })

  expect(paragraph).toMatchObject({
    type: 'paragraph',
    children: [
      { type: 'text', value: 'row #1' },
      { type: 'text', value: ' and ' },
      issueLink('#2', 2)
    ]
  })
})

it('marks past a blockquote marker on the next line of the same text node', () => {
  expect(linkedParagraph('> a \\#1\n> b #2')).toMatchObject({
    type: 'blockquote',
    children: [
      {
        type: 'paragraph',
        children: [{ type: 'text', value: 'a #1\nb ' }, issueLink('#2', 2)]
      }
    ]
  })
})

it('marks past continuation indentation on the next line of the same text node', () => {
  expect(linkedParagraph('foo \\#1\n  bar #2')).toMatchObject({
    type: 'paragraph',
    children: [{ type: 'text', value: 'foo #1\nbar ' }, issueLink('#2', 2)]
  })
})

it('keeps a marker out of inline code and leaves its authored text alone', () => {
  const markdown = 'see `a\u{E000}b` and \\#1'
  const paragraph = parseMarked(markdown).children[0]
  expect(paragraph).toMatchObject({
    type: 'paragraph',
    children: [
      { type: 'text', value: 'see ' },
      { type: 'inlineCode', value: 'a\u{E000}b' },
      { type: 'text' }
    ]
  })
})

it('keeps an authored escape marker in inline code through the link pass', () => {
  const markdown = 'see `a\u{E000}b` here #3'
  const tree = parseMarked(markdown)
  linkGitHubReferences(tree, { owner: 'acme', repo: 'widgets' })
  expect(tree.children[0]).toMatchObject({
    type: 'paragraph',
    children: [
      { type: 'text', value: 'see ' },
      { type: 'inlineCode', value: 'a\u{E000}b' },
      { type: 'text', value: ' here ' },
      issueLink('#3', 3)
    ]
  })
})

it.each([
  ['R&D', 'R&D'],
  ['&notAnEntity;', '&notAnEntity;'],
  ['&#x1F600; &NotEqualTilde;', '😀 ≂̸'],
  ['a\uE000b &#xE000;', 'a\uE000b \uE000'],
  ['a\0b &#0;', 'a\uFFFDb \uFFFD']
])('preserves %s and distinguishes escaped and bare references after it', (source, text) => {
  expect(linkedParagraph(`${source} \\#1 then #2`)).toMatchObject({
    children: [{ type: 'text', value: `${text} #1 then ` }, issueLink('#2', 2)]
  })
})

it('retains a private-use character in prose without references', () => {
  expect(linkedParagraph('a\uE000b')).toMatchObject({
    children: [{ type: 'text', value: 'a\uE000b' }]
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
