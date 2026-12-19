import { describe, expect, it } from 'vitest'
import type { BotItemLinkView } from './bot-items'
import { botItemGitHubRef, botItemLinkRows } from './bot-item-link-rows'

function refs(links: BotItemLinkView[]): string[] {
  return botItemLinkRows(links).flatMap((row) =>
    row.kind === 'github' ? [botItemGitHubRef(row)] : []
  )
}

describe('botItemGitHubRef', () => {
  it('names only the repo of a link outside the item repo', () => {
    expect(
      refs([
        { kind: 'url', ref: 'https://github.com/acme/web/pull/482' },
        { kind: 'url', ref: 'https://github.com/acme/web/pull/483' },
        { kind: 'url', ref: 'https://github.com/acme/api/pull/91' }
      ])
    ).toEqual(['#482', '#483', 'acme/api#91'])
  })

  it('keeps #N when every link is in one repo', () => {
    expect(refs([{ kind: 'url', ref: 'https://github.com/acme/web/pull/128' }])).toEqual(['#128'])
  })
})
