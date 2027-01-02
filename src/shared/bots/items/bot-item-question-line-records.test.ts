import { expect, it } from 'vitest'
import * as z from 'zod'
import {
  botItemAnswerDraftShape,
  botItemQuestionLineRecords
} from './bot-item-question-line-records'

const records = botItemQuestionLineRecords<{ words: string }>({
  format: 1,
  line: () => z.object({ question: z.string(), words: z.string() })
})

it('gives a prose-only question a persistent draft slot that clears', () => {
  const prose = { body: 'What now?', decisions: [] }
  const shape = botItemAnswerDraftShape(prose)
  const stored = records.write(shape, [{ words: 'Later' }])
  expect(stored).not.toBe('')
  expect(records.read(shape, stored).map((line) => line?.words)).toEqual(['Later'])
  expect(records.write(shape, [null])).toBe('')
})
