import { expect, it } from 'vitest'
import { parseQuiboPullRequestUrl } from './ticket-changes'
import { changeDiagramsComment, filesByAreaDiagram } from './ticket-diagrams'

it('keeps a file name from ending its label or adding Mermaid syntax', () => {
  const path = 'src/a"]\n  click f0 "javascript:x" <b>;%%.ts'
  expect(filesByAreaDiagram([{ path, added: 1, removed: 0 }])).toBe(
    [
      'flowchart LR',
      '  all["1 file · +1 −0"]',
      '  all --> a0["src<br/>1 file · +1 −0"]',
      '  a0 --> f0["a#34;#93;   click f0 #34;javascript#58;x#34; #60;b#62;#59;#37;#37;.ts"]'
    ].join('\n')
  )
})

it('keeps agent text inside its code block in the pull request comment', () => {
  const comment = changeDiagramsComment({
    headOid: 'abc',
    base: 'main',
    createdAt: '',
    agentLabel: null,
    partial: false,
    files: [],
    sequence: 'sequenceDiagram\n````\n@everyone',
    beforeAfter: 'flowchart LR'
  })
  expect(comment).toContain('\n`````mermaid\nsequenceDiagram\n````\n@everyone\n`````\n')
})

it('accepts only github.com pull requests', () => {
  expect(parseQuiboPullRequestUrl('https://github.com/acme/shop/pull/40')).toEqual({
    owner: 'acme',
    repo: 'shop',
    number: 40
  })
  for (const url of [
    'http://github.com/acme/shop/pull/40',
    'https://github.com.evil.example/acme/shop/pull/40',
    'https://github.com/../shop/pull/40',
    'https://github.com/acme/shop/issues/40'
  ]) {
    expect(parseQuiboPullRequestUrl(url)).toBeNull()
  }
})
