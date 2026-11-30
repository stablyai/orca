import { expect, it } from 'vitest'
import { botGroupSendTarget } from './bot-group-send-target'

const room = {
  revision: 3,
  members: [
    { botId: 'ada', sessionId: 'session-ada' },
    { botId: 'grace', sessionId: 'session-grace' }
  ]
}
const bots = [
  { id: 'grace', name: 'Grace' },
  { id: 'ada', name: 'Ada' },
  { id: 'linus', name: 'Linus' }
]

it('changes the send target only when who a post reaches can change', () => {
  const armed = botGroupSendTarget('group-1', undefined, room, bots)
  // A fresh read of the same room, its bots listed in another order, is the same audience.
  expect(botGroupSendTarget('group-1', undefined, { ...room }, bots.toReversed())).toBe(armed)
  expect(
    botGroupSendTarget('group-1', undefined, room, [
      ...bots.slice(0, 2),
      { id: 'linus', name: 'Lin' }
    ])
  ).toBe(armed)
  // Another client set Replies to All: a new revision may start a turn for every bot.
  expect(botGroupSendTarget('group-1', undefined, { ...room, revision: 4 }, bots)).not.toBe(armed)
  // Renaming Ada turns "@Ada" into plain text, which reaches every member under Replies: All.
  expect(
    botGroupSendTarget('group-1', undefined, room, [bots[0], { id: 'ada', name: 'Adele' }, bots[2]])
  ).not.toBe(armed)
})
