import { expect, it } from 'vitest'
import { resolveBotLinkOnComputer, type BotLinkHostAnswer } from './bot-link-resolution'

const bot = { id: 'owner-bot', name: 'Owner bot', folderWorkspaceId: 'home' }
const answer = (hostId: string, ...bots: (typeof bot)[]): BotLinkHostAnswer => ({
  hostId,
  answer: { kind: 'bots', bots }
})

it('opens a link only on the computer it names, never on another with the same bot id', () => {
  const both = [answer('local', bot), answer('paired', bot)]
  expect(resolveBotLinkOnComputer('owner-bot', both, ['paired'])).toEqual({
    kind: 'open',
    match: { hostId: 'paired', bot }
  })
  expect(resolveBotLinkOnComputer('owner-bot', both, [])).toEqual({ kind: 'unpaired' })
  expect(
    resolveBotLinkOnComputer(
      'owner-bot',
      [answer('local', bot), { hostId: 'paired', answer: { kind: 'unreachable' } }],
      ['paired']
    )
  ).toEqual({ kind: 'unreachable', hostIds: ['paired'] })
  expect(
    resolveBotLinkOnComputer('owner-bot', [answer('local', bot), answer('paired')], ['paired'])
  ).toEqual({ kind: 'missing' })
})
