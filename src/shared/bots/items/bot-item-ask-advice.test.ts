import { expect, it } from 'vitest'
import { botItemAskAdvice } from './bot-item-ask-advice'

it('asks for a reworded question only when the write asked one', () => {
  const asked = {
    context: 'Two colors left.',
    questions: [{ prompt: 'Banner color', options: [] }]
  }
  expect(botItemAskAdvice({ ask: asked })?.codes).toEqual(['no_question'])
  expect(botItemAskAdvice({ comment: 'Awaiting the banner decision' })?.codes).toEqual(['no_ask'])
  expect(botItemAskAdvice({ comment: 'Which banner do you like?' })).toBeNull()
})

it('recognizes an Armenian question mark within the question', () => {
  const prompt = 'Կարո՞ղ եք հաստատել փոփոխությունը։'

  expect(botItemAskAdvice({ ask: { questions: [{ prompt, options: [] }] } })).toBeNull()
  expect(botItemAskAdvice({ comment: prompt })).toBeNull()
})
