import { expect, it } from 'vitest'
import { botItemLinkRows, botItemWithNewerPrState } from './bot-item-link-rows'

it('prefers a later local PR preview and gives the host snapshot precedence on ties', () => {
  const [row] = botItemLinkRows([{ kind: 'url', ref: 'https://github.com/acme/app/pull/42' }])
  if (row?.kind !== 'github') {
    throw new Error('Expected a GitHub row')
  }
  // The host's clock runs far ahead: only when this window saw its read counts.
  const host = { ...row, state: 'open' as const, checkedAt: 900_000, checks: 'success' }

  expect(botItemWithNewerPrState(host, 200, { state: 'closed', fetchedAt: 199 })).toBe(host)
  expect(botItemWithNewerPrState(host, 200, { state: 'merged', fetchedAt: 200 })).toBe(host)
  expect(botItemWithNewerPrState(host, 200, { state: 'merged', fetchedAt: 201 })).toMatchObject({
    state: 'merged',
    checks: null
  })
})
