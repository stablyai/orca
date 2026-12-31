import { expect, it } from 'vitest'
import {
  botItemPickedReplies,
  botItemQuestionShape,
  type BotItemQuestionShape
} from './bot-item-ask'
import { botItemQuestionPairing } from './bot-item-question-answers'
import type { BotItemEvent } from './bot-items'
import {
  botItemAnswer,
  botItemAnswersText,
  botItemNamedAnswers,
  botItemRideAlongText,
  botItemWordsBesideAnswers
} from './bot-item-answer-lines'

it('keeps each answer on its own line when two questions share a first line', () => {
  const shape: BotItemQuestionShape = {
    body: '',
    decisions: [
      { question: '# Target?\nStaging hosts', replies: [] },
      { question: 'Target?\nProduction hosts', replies: [] }
    ]
  }
  const answers = ['the internal ones', 'none yet']
  expect(botItemNamedAnswers(shape, botItemAnswersText(shape, answers))).toEqual(answers)
  const later = [null, 'none yet']
  // Posted with the first left out, the second keeps its place too; a place after the last answer
  // isn't written, and no answers write nothing.
  expect(botItemAnswersText(shape, later)).toBe('Target? →\nTarget? → none yet')
  expect(botItemNamedAnswers(shape, botItemAnswersText(shape, later))).toEqual(later)
  expect(botItemAnswersText(shape, ['the internal ones', null])).toBe('Target? → the internal ones')
  expect(botItemAnswersText(shape, [null, null])).toBe('')
})

it('keeps the lines of an answer to one of several questions', () => {
  const shape = botItemQuestionShape({
    ask: {
      questions: [
        { prompt: 'Which steps?', options: [{ label: 'None' }, { label: 'Tag\nUpload' }] },
        { prompt: 'Who signs off?', options: [{ label: 'Mia' }] }
      ]
    }
  })
  const answers = ['None\n\n```sh\nif true; then\n  ls\nfi\n```', 'Mia']
  const posted = botItemAnswersText(shape, answers)
  expect(posted.split('\n').at(-1)).toBe('Who signs off? → Mia')
  expect(posted).not.toMatch(/ $/m)
  expect(botItemNamedAnswers(shape, posted)).toEqual(answers)
  // Its first line alone is a quick reply; the answer is not.
  expect(botItemAnswer(shape, 0, { text: posted })).toEqual({ words: answers[0], picked: false })
  const picked = botItemAnswersText(shape, ['Tag\nUpload', 'Mia'])
  expect(botItemAnswer(shape, 0, { text: picked })).toEqual({ words: 'Tag\nUpload', picked: true })
  const withWords = botItemRideAlongText(shape, answers, 'Also:\n  - tag it')
  expect(botItemNamedAnswers(shape, withWords)).toEqual(answers)
  expect(botItemWordsBesideAnswers(shape, withWords, [true, true])).toBe('Also:\n  - tag it')
})

it('round-trips a typed answer that would otherwise make a longer question heading', () => {
  const shape = botItemQuestionShape({
    ask: {
      questions: ['Keep', 'Keep → x?', 'Keep →  x?'].map((prompt) => ({ prompt, options: [] }))
    }
  })
  const answers = ['x? → No', null, null]
  const posted = botItemAnswersText(shape, answers)
  expect(posted).toBe('Keep →   x? → No')
  expect(botItemNamedAnswers(shape, posted)).toEqual(answers)
  expect(botItemNamedAnswers(shape, 'Keep → x? → No')).toEqual([null, 'No', null])
})

it('reads answers and drafts written with the question line older builds wrote', () => {
  const ask = {
    questions: [
      { prompt: 'Rename `__init__` loader?', options: [{ label: 'Yes' }, { label: 'No' }] },
      { prompt: 'Keep `_private_` helper?', options: [{ label: 'Yes' }, { label: 'No' }] }
    ]
  }
  const shape = botItemQuestionShape({ ask })
  // What a v1.4.272 phone, server or draft holds: code spans lost their `_` pairs.
  const both = 'Rename init loader? → Yes\nKeep private helper? → drop it'
  expect(botItemNamedAnswers(shape, both)).toEqual(['Yes', 'drop it'])
  expect(botItemPickedReplies(shape, { text: 'Keep private helper? → No' })[1]).toEqual([
    { label: 'No', recommended: false }
  ])
  const events: BotItemEvent[] = [
    {
      id: 'e1',
      kind: 'commented',
      actor: { kind: 'bot', botId: 'b', chatId: 'c' },
      data: { ask },
      at: 1
    },
    {
      id: 'e2',
      kind: 'commented',
      actor: { kind: 'owner' },
      data: { text: 'Keep private helper? → No' },
      at: 2
    }
  ]
  const answers = botItemQuestionPairing({ status: 'needs_you' }, events).questions.get(
    'e1'
  )?.answers
  expect(answers?.map((event) => event?.id ?? null)).toEqual([null, 'e2'])
})

it("keeps a line on the question it names when another's old line reads the same", () => {
  const shape = botItemQuestionShape({
    ask: {
      questions: [
        { prompt: 'Keep `_private_` helper?', options: [{ label: 'No' }] },
        { prompt: 'Keep private helper?', options: [{ label: 'No' }] }
      ]
    }
  })
  expect(botItemNamedAnswers(shape, 'Keep private helper? → drop it')).toEqual([null, 'drop it'])
  expect(botItemPickedReplies(shape, { text: 'Keep private helper? → No' })).toEqual([
    [],
    [{ label: 'No', recommended: false }]
  ])
  // A shorter current head that also matches leaves a longer old one its line.
  const lead = botItemQuestionShape({
    ask: {
      questions: [
        { prompt: 'Keep', options: [] },
        { prompt: 'Keep → `_x_`?', options: [] }
      ]
    }
  })
  expect(botItemNamedAnswers(lead, 'Keep → x? → No')).toEqual([null, 'No'])
})
