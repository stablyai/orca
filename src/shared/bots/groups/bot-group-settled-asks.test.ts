import { expect, it } from 'vitest'
import type { BotGroupMessage, BotGroupTurn } from './bot-group-schema'
import { settledBotGroupAsks } from './bot-group-settled-asks'

const ADA = { id: 'ada', name: 'Ada' }
const BEN = { id: 'ben', name: 'Ben' }
let sequence = 0

function line(
  id: string,
  by: typeof ADA,
  turn: Partial<BotGroupTurn>,
  rest: Partial<BotGroupMessage> = {}
): BotGroupMessage {
  sequence += 1
  return {
    id,
    groupId: 'group',
    sequence,
    createdAt: sequence,
    author: { kind: 'bot', ...by },
    text: '',
    serves: { id: 'post' },
    turns: [
      {
        operationId: id,
        botId: by.id,
        botName: by.name,
        avatar: null,
        agent: 'claude',
        sessionId: by.id,
        ...turn
      }
    ],
    ...rest
  }
}

const answered = line(
  'ask',
  BEN,
  { reply: null, outcome: 'success', answer: '290 euro' },
  { requester: { ...ADA, answerFolds: true } }
)
const read = (turn: Partial<BotGroupTurn>) => line('read', ADA, turn, { answeredBy: BEN })

// An answer folded too early hides the only thing the room has to show.
it('keeps an answer in the room until its asker has read it and spoken', () => {
  const settled = (...below: BotGroupMessage[]) => [...settledBotGroupAsks([answered, ...below])]
  expect(settled()).toEqual([])
  expect(settled(line('other', ADA, { reply: 'I asked Ben.', outcome: 'success' }))).toEqual([])
  expect(settled(read({}))).toEqual([])
  expect(settled(read({ reply: null, outcome: 'success' }))).toEqual([])
  expect(settled(read({ reply: 'Take Te', outcome: 'interruption' }))).toEqual([])
  expect(settled(read({ reply: 'Take Team.', outcome: 'success' }))).toEqual(['ask'])
})
