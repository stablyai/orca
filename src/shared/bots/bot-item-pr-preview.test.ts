import { expect, it } from 'vitest'
import { botItemLinkRows, botItemWithNewerPrState } from './bot-item-link-rows'

it('prefers a newer PR preview and gives the host snapshot precedence on ties', () => {
  const [row] = botItemLinkRows([{ kind: 'url', ref: 'https://github.com/acme/app/pull/42' }])
  if (row?.kind !== 'github') {
    throw new Error('Expected a GitHub row')
  }
  const host = { ...row, state: 'open' as const, checkedAt: 200, checks: 'success' }

  expect(botItemWithNewerPrState(host, { state: 'closed', fetchedAt: 199 })).toBe(host)
  expect(botItemWithNewerPrState(host, { state: 'merged', fetchedAt: 200 })).toBe(host)
  expect(botItemWithNewerPrState(host, { state: 'merged', fetchedAt: 201 })).toMatchObject({
    state: 'merged',
    checks: null
  })
})
