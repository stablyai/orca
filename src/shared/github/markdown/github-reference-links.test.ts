import remarkParse from 'remark-parse'
import { unified } from 'unified'
import { expect, it } from 'vitest'
import { linkGitHubReferences } from './github-reference-links'

function linkedParagraph(markdown: string): unknown {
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

function linksIn(markdown: string, source: string | undefined = markdown): unknown {
  const tree = unified().use(remarkParse).parse(markdown)
  linkGitHubReferences(tree, { owner: 'acme', repo: 'widgets' }, source)
  return tree.children[0]
}

const issueLink = (label: string, number: number): unknown => ({
  type: 'link',
  url: `https://github.com/acme/widgets/issues/${number}`,
  title: null,
  children: [{ type: 'text', value: label }]
})

it('keeps an escaped reference as text', () => {
  expect(linksIn('row \\#1 here')).toMatchObject({
    type: 'paragraph',
    children: [{ type: 'text', value: 'row #1 here' }]
  })
})

it('still links the unescaped reference beside an escaped one', () => {
  expect(linksIn('\\#1 then #2')).toMatchObject({
    type: 'paragraph',
    children: [{ type: 'text', value: '#1 then ' }, issueLink('#2', 2)]
  })
})

it('reads an even run of backslashes as a plain escape before the reference', () => {
  expect(linksIn('\\\\#3')).toMatchObject({
    type: 'paragraph',
    children: [{ type: 'text', value: '\\' }, issueLink('#3', 3)]
  })
})

it('links references again once an entity before them shifts the text off its source offsets', () => {
  const markdown = 'a &amp; b #4'
  expect(linksIn(markdown)).toMatchObject({
    type: 'paragraph',
    children: [{ type: 'text', value: 'a & b ' }, issueLink('#4', 4)]
  })
})
