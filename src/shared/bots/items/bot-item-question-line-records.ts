// What this device keeps per question line of one ask (held answers, Other… words), stored as one
// string: each line's record under its question, so it follows its line however the ask orders them.
import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import type { BotItemQuestionShape } from './bot-item-ask'

type QuestionLineRecord<T> = T & { question: string }

/** A stable slot for a question with no decision lines, so its answer draft has somewhere to live. */
export const BOT_ITEM_PROSE_ANSWER_SLOT = 'prose-answer'

export function botItemAnswerDraftShape(shape: BotItemQuestionShape): BotItemQuestionShape {
  return shape.decisions.length > 0
    ? shape
    : { ...shape, decisions: [{ question: BOT_ITEM_PROSE_ANSWER_SLOT, replies: [] }] }
}

export function botItemQuestionLineRecords<T extends object>({
  format,
  line,
  legacy
}: {
  /** Bumped only with a change to what a stored line holds; other text reads as `legacy`, else none. */
  format: number
  line: () => z.ZodType<QuestionLineRecord<T>>
  /** Records from text an older build stored. */
  legacy?: (shape: BotItemQuestionShape, stored: string) => QuestionLineRecord<T>[]
}): {
  /** Every stored record, by its question, in the order stored. */
  lines: (shape: BotItemQuestionShape, stored: string) => QuestionLineRecord<T>[]
  /** What the draft store keeps for `lines`: empty when there is none. */
  writeLines: (lines: readonly QuestionLineRecord<T>[]) => string
  /** Per question line, its stored record (its `question` with it); null where none is. */
  read: (shape: BotItemQuestionShape, stored: string) => (QuestionLineRecord<T> | null)[]
  /** What the draft store keeps for per-line records: empty when no line has one. */
  write: (shape: BotItemQuestionShape, records: readonly (T | null | undefined)[]) => string
} {
  const Stored = lazyZodSchema(() => z.object({ v: z.literal(format), lines: z.array(line()) }))
  const parse = (stored: string): QuestionLineRecord<T>[] | null => {
    if (!stored.startsWith('{')) {
      return null
    }
    try {
      const parsed = Stored.safeParse(JSON.parse(stored))
      return parsed.success ? parsed.data.lines : null
    } catch {
      return null
    }
  }
  const lines = (shape: BotItemQuestionShape, stored: string): QuestionLineRecord<T>[] =>
    parse(stored) ?? legacy?.(shape, stored) ?? []
  const writeLines = (records: readonly QuestionLineRecord<T>[]): string =>
    records.length > 0 ? JSON.stringify({ v: format, lines: records }) : ''
  return {
    lines,
    writeLines,
    read: (shape, stored) => {
      const records = lines(shape, stored)
      return shape.decisions.map(
        ({ question }) => records.find((record) => record.question === question) ?? null
      )
    },
    write: (shape, records) =>
      writeLines(
        shape.decisions.flatMap(({ question }, index) => {
          const record = records[index]
          return record ? [{ question, ...record }] : []
        })
      )
  }
}
