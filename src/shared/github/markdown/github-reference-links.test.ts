import remarkParse from 'remark-parse'
import { unified } from 'unified'
import { expect, it } from 'vitest'
import { linkGitHubReferences, type GitHubRepoReference } from './github-reference-links'

function linkedParagraph(
  markdown: string,
  defaultRepo: GitHubRepoReference | null = { owner: 'acme', repo: 'widgets' }
): unknown {
  const tree = unified().use(remarkParse).parse(markdown)
  linkGitHubReferences(tree, defaultRepo)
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

it('leaves a bare #N as plain text when there is no default repo', () => {
  // Native chat passes no default repo for agent replies, so a bare #N must not
  // become a link to some assumed repo.
  expect(linkedParagraph('see #123', null)).toMatchObject({
    type: 'paragraph',
    children: [{ type: 'text', value: 'see #123' }]
  })
})

it('links an explicit owner/repo#N even without a default repo', () => {
  expect(linkedParagraph('see acme/api#123', null)).toMatchObject({
    type: 'paragraph',
    children: [
      { type: 'text', value: 'see ' },
      {
        type: 'link',
        url: 'https://github.com/acme/api/issues/123',
        children: [{ type: 'text', value: 'acme/api#123' }]
      }
    ]
  })
})

it('links a bare #N against the default repo when one is given', () => {
  // Other callers still pass a default repo and keep the bare-#N shortcut.
  expect(linkedParagraph('see #123')).toMatchObject({
    type: 'paragraph',
    children: [
      { type: 'text', value: 'see ' },
      {
        type: 'link',
        url: 'https://github.com/acme/widgets/issues/123',
        children: [{ type: 'text', value: '#123' }]
      }
    ]
  })
})
