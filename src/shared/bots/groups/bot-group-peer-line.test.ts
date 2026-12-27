import { expect, it } from 'vitest'
import { botGroupPeerLine } from './bot-group-peer-line'
import { BotGroupMessageSchema, type BotGroupMessage } from './bot-group-schema'

const asked = (requester?: NonNullable<BotGroupMessage['requester']>): BotGroupMessage => ({
  id: 'mail:writer:1',
  groupId: 'room',
  sequence: 2,
  author: { kind: 'bot', id: 'writer', name: 'Writer' },
  text: 'Scout asked Writer',
  createdAt: 1,
  ...(requester ? { requester } : {}),
  turns: [
    {
      operationId: 'writer-turn',
      botId: 'writer',
      botName: 'Writer',
      avatar: null,
      agent: 'claude',
      sessionId: 'bot-group-member-writer'
    }
  ]
})

it('shows the ask text a peer question carries', () => {
  expect(botGroupPeerLine(asked({ id: 'scout', name: 'Scout', question: 'Notes ready?' }))).toEqual(
    {
      kind: 'asked',
      from: 'Scout',
      to: 'Writer',
      question: 'Notes ready?'
    }
  )
})

it('keeps older peer questions readable without ask text', () => {
  expect(botGroupPeerLine(asked({ id: 'scout', name: 'Scout' }))).toEqual({
    kind: 'asked',
    from: 'Scout',
    to: 'Writer'
  })
})

it('never attaches ask text to a status hand-off', () => {
  expect(
    botGroupPeerLine(asked({ id: 'scout', name: 'Scout', told: true, question: 'ignored' }))
  ).toEqual({ kind: 'told', from: 'Scout', to: 'Writer' })
})

it('keeps the ask text from stored messages and ignores an empty one', () => {
  const stored = BotGroupMessageSchema.parse(
    asked({ id: 'scout', name: 'Scout', question: 'What did the notes say?' })
  )
  expect(stored.requester?.question).toBe('What did the notes say?')
  const empty = BotGroupMessageSchema.parse(asked({ id: 'scout', name: 'Scout', question: '' }))
  expect(empty.requester).toEqual({ id: 'scout', name: 'Scout' })
})
