import { expect, it } from 'vitest'
import { botItemAskText, botItemQuestionShape, type BotItemAsk } from './bot-item-ask'
import { botItemQuestionEvent, botItemQuestionView } from './bot-item-question-view'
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
  const data = { text: botItemAskText(ask), ask }
  const question = botItemQuestionView('e5', data, false, 500)
  const event = botItemQuestionEvent(makeTestBotItem(1, { updatedAt: 900 }), question)
  expect(botItemQuestionShape(event.data)).toEqual(botItemQuestionShape(data))
  expect(event).toMatchObject({ id: 'e5', kind: 'commented', at: 500, data: { text: data.text } })
})
