import { describe, expect, it } from 'vitest'
import { botItemLinkedRef, botItemWorkLinks } from './bot-item-work-links'

const rows = botItemWorkLinks([
  { kind: 'pr', ref: 'Acme/Web#812', pr: null },
  {
    kind: 'url',
    ref: 'https://github.com/acme/web/issues/790',
    issue: { title: 'Share dialog loses the link', state: 'closed' }
  },
  { kind: 'url', ref: 'https://docs.example.com/spec' }
])

describe('botItemLinkedRef', () => {
  it('names a PR or issue owner/repo#n, with the URL to open and the item’s read of it', () => {
    expect(botItemLinkedRef('pr:acme/web#812', rows)).toMatchObject({
      text: 'acme/web#812',
      url: 'https://github.com/acme/web/pull/812',
      row: { type: 'pr', number: 812 }
    })
    expect(
      botItemLinkedRef('url:https://github.com/acme/web/issues/790#issuecomment-1', rows)
    ).toMatchObject({
      text: 'acme/web#790',
      url: 'https://github.com/acme/web/issues/790#issuecomment-1',
      row: { type: 'issue', state: 'closed' }
    })
  })

  it('opens nothing but http(s)', () => {
    expect(botItemLinkedRef('url:https://docs.example.com/spec', rows).url).toBe(
      'https://docs.example.com/spec'
    )
    for (const word of [
      'url:javascript:alert(1)',
      'url:javascript://github.com/acme/web/pull/1',
      'url:file:///etc/passwd',
      'file:https://docs.example.com/spec',
      'pr:javascript:alert(1)',
      'dispatch:ctx_1'
    ]) {
      expect(botItemLinkedRef(word, rows).url).toBeNull()
    }
    expect(
      botItemWorkLinks([{ kind: 'url', ref: 'javascript://github.com/a/b/issues/1' }])
    ).toEqual([])
  })
})
