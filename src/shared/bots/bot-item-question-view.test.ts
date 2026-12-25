import { expect, it } from 'vitest'
import { botItemAskText, botItemQuestionShape, type BotItemAsk } from './bot-item-ask'
import {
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
