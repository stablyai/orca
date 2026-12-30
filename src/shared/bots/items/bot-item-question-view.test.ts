import { expect, it } from 'vitest'
import { botItemAskText, botItemQuestionShape, type BotItemAsk } from './bot-item-ask'
import {
  botItemChatQuestions,
  botItemEarlyQuestion,
  botItemQuestionEvent,
  botItemQuestionView
} from './bot-item-question-view'
import { makeTestBotItem } from './bot-item.test-fixture'

const north = { label: 'North', detail: 'Near the station' }
const cases: BotItemAsk[] = [
  { questions: [{ prompt: 'Which hall?', options: [north, { label: 'South' }], recommended: 1 }] },
  {
    context: '**Two** halls are free.\n\n- North\n- South\n\nWhich hall?',
    questions: [
      { prompt: 'Which hall?', options: [north] },
      { prompt: 'Which days?', options: [{ label: 'Mon' }, { label: 'Tue' }], multi: true }
    ]
  }
]

it.each(cases)('rebuilds the whole question comment from the item view', (ask) => {
  const asked = { actor: { kind: 'bot' as const, botId: 'asker', chatId: 'its-chat' }, at: 500 }
  const data = { text: botItemAskText(ask), ask }
  const question = botItemQuestionView('e5', data, false, asked)
  const event = botItemQuestionEvent(makeTestBotItem(1, { updatedAt: 900 }), question)
  expect(botItemQuestionShape(event.data)).toEqual(botItemQuestionShape(data))
  expect(event).toMatchObject({ id: 'e5', kind: 'commented', ...asked, data: { text: data.text } })
})

it('leaves a question for the full read when its row lacks who asked it or its answers so far', () => {
  const asked = { actor: { kind: 'orca' as const, why: 'test' }, at: 500 }
  const early = (question: ReturnType<typeof botItemQuestionView>) =>
    botItemEarlyQuestion(makeTestBotItem(1, { status: 'needs_you', question }))?.length
  const data = { text: 'Which hall?' }
  expect(early(botItemQuestionView('e5', data, false, asked))).toBe(1)
  expect(early(botItemQuestionView('e5', data))).toBeUndefined()
  expect(early(botItemQuestionView('e5', data, true, asked))).toBeUndefined()
})

it('leaves a comment for the full read while an older ask is the one still open', () => {
  const asked = { actor: { kind: 'orca' as const, why: 'test' }, at: 500 }
  const question = botItemQuestionView('e5', { text: 'Which hall?' }, false, asked)
  const early = (waitingAsk: string) =>
    botItemEarlyQuestion(makeTestBotItem(1, { status: 'needs_you', question, waitingAsk }))?.length
  expect(early('e5')).toBe(1)
  expect(early('e3')).toBeUndefined()
})

it('lists the waiting asks of one chat, including an automation run chat', () => {
  const ask = (eventId: string, text: string) => ({
    eventId,
    text,
    decisions: [{ question: text, replies: [{ label: 'Yes', recommended: true }] }]
  })
  const home = makeTestBotItem(1, {
    status: 'needs_you',
    question: ask('e5', 'Send it?')
  })
  const run = makeTestBotItem(2, {
    status: 'needs_you',
    chat: { id: 'run-chat', kind: 'automation', title: 'Daily run 1' },
    question: ask('e7', 'Which inbox?')
  })
  const items = [
    home,
    run,
    makeTestBotItem(3, {
      status: 'needs_you',
      chat: { id: 'other-chat', kind: 'chat', title: 'Other' },
      question: ask('e8', 'Other chat?')
    }),
    makeTestBotItem(4, { status: 'working', question: ask('e9', 'Already moving?') }),
    makeTestBotItem(5, { status: 'needs_you', question: null }),
    makeTestBotItem(6, {
      status: 'needs_you',
      question: ask('e10', 'Old ask?'),
      waitingAsk: 'e1'
    })
  ]
  expect(botItemChatQuestions(items, 'run-chat')).toEqual([
    { item: run, question: run.question, askId: 'e7' }
  ])
  expect(botItemChatQuestions(items, 'chat-home').map(({ item }) => item.number)).toEqual([1])
  expect(botItemChatQuestions(items, null)).toEqual([])
})
