import remarkParse from 'remark-parse'
import { unified } from 'unified'
import { expect, it } from 'vitest'
import { linkGitHubReferences, markEscapedGitHubReferences } from './github-reference-links'

type Node = { type: string; value?: string; children?: Node[] }

function linkedParagraph(markdown: string): unknown {
  const tree = unified().use(remarkParse).parse(markdown)
  markEscapedGitHubReferences(tree, markdown)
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
  const tree = unified().use(remarkParse).parse(markdown)
  markEscapedGitHubReferences(tree, markdown)
  // Mimic the mention pass: split the paragraph text into fresh nodes that carry no position.
  const paragraph = tree.children[0] as Node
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
  const tree = unified().use(remarkParse).parse(markdown) as unknown as {
    type: 'root'
    children: { type: string; children: Node[] }[]
  }
  markEscapedGitHubReferences(tree, markdown)
  expect(tree.children[0].children[1]).toMatchObject({ type: 'inlineCode', value: 'a\u{E000}b' })
})

it('keeps an authored escape marker in inline code through the link pass', () => {
  const markdown = 'see `a\u{E000}b` here #3'
  const tree = unified().use(remarkParse).parse(markdown)
  markEscapedGitHubReferences(tree, markdown)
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
