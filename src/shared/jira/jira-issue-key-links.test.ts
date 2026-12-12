import remarkParse from 'remark-parse'
import { unified } from 'unified'
import { expect, it } from 'vitest'
import { linkJiraIssueKeys } from './jira-issue-key-links'

const sites = new Map([['ABC', 'https://acme.atlassian.net/']])

function linked(markdown: string): unknown {
  const tree = unified().use(remarkParse).parse(markdown)
  linkJiraIssueKeys(tree, sites)
  return tree.children[0]
}

it('links only keys of known projects, outside code, links and paths', () => {
  expect(
    linked(
      'ABC-123 is done, not UTF-8 or SHA-256; `ABC-1`, [ABC-2](https://x.test), src/ABC-3.ts, ABC-4/foo'
    )
  ).toMatchObject({
    children: [
      { type: 'link', url: 'https://acme.atlassian.net/browse/ABC-123' },
      { type: 'text', value: ' is done, not UTF-8 or SHA-256; ' },
      { type: 'inlineCode', value: 'ABC-1' },
      { type: 'text', value: ', ' },
      { type: 'link', url: 'https://x.test' },
      { type: 'text', value: ', src/ABC-3.ts, ABC-4/foo' }
    ]
  })
})
