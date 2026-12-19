import { expect, it } from 'vitest'
import { botItemAskText, type BotItemAsk } from './bot-item-ask'
import { botItemAskContext } from './bot-item-ask-context'
import { botItemQuestionView } from './bot-item-question-view'

const options = [{ label: 'CSV', detail: 'Opens in a spreadsheet' }, { label: 'JSON' }]

function contextOf(ask: BotItemAsk): string | null {
  const { text, decisions } = botItemQuestionView('e1', { text: botItemAskText(ask), ask })
  return botItemAskContext(text, decisions ?? [])
}

it("splits an ask's context from the text it was written with", () => {
  const context = 'Both work.\n\nCSV or JSON?\n   - CSV'
  expect(
    contextOf({ context, questions: [{ prompt: 'CSV or JSON?', options, recommended: 1 }] })
  ).toBe('Both work.\n\nCSV or JSON?\n   - CSV')
  expect(contextOf({ questions: [{ prompt: 'CSV or JSON?', options }] })).toBe('')
})

it('reports text another build wrote differently, so its context is never dropped', () => {
  const { decisions } = botItemQuestionView('e1', {
    text: '',
    ask: { questions: [{ prompt: 'CSV or JSON?', options }] }
  })
  expect(botItemAskContext('Read this first. CSV or JSON?', decisions ?? [])).toBeNull()
})
