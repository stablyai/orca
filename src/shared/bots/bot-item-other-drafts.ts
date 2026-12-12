// An ask's Other… words, typed and not sent, per question line: stored as one string beside the ask's
// held answers, so a remounted card hands them back and a closed ask can show them as unsent.
import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import type { BotItemQuestionShape } from './bot-item-ask'

// Bumped only with a change to what a stored line holds; anything else reads as no draft.
const FORMAT = 1

const StoredDrafts = lazyZodSchema(() =>
  z.object({
    v: z.literal(FORMAT),
    lines: z.array(z.object({ question: z.string(), words: z.string() }))
  })
)

type StoredDraft = { question: string; words: string }

/** Stored drafts by their question; null for text this build does not read. */
function storedDrafts(stored: string): StoredDraft[] | null {
  if (!stored.startsWith('{')) {
    return null
  }
  try {
    const parsed = StoredDrafts.safeParse(JSON.parse(stored))
    return parsed.success ? parsed.data.lines : null
  } catch {
    return null
  }
}

/** An ask's Other… drafts, per question line, from what the draft store keeps: '' where none. */
export function readBotItemOtherDrafts(shape: BotItemQuestionShape, stored: string): string[] {
  const lines = storedDrafts(stored) ?? []
  return shape.decisions.map(
    ({ question }) => lines.find((line) => line.question === question)?.words ?? ''
  )
}

/** What the draft store keeps for an ask's Other… fields: empty when every line is blank. */
export function writeBotItemOtherDrafts(
  shape: BotItemQuestionShape,
  drafts: readonly string[]
): string {
  const lines = shape.decisions.flatMap(({ question }, index) => {
    const words = drafts[index] ?? ''
    return words.trim() ? [{ question, words }] : []
  })
  return lines.length > 0 ? JSON.stringify({ v: FORMAT, lines }) : ''
}
