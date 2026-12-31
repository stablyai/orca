// A wish: somebody asks for a change to a bot's soul or memory, and its owner or a team admin decides.
// Not an item: it has its own list, which only they can read.

/** Whole lines, `\n` between them: an empty `old` adds, an empty `next` removes. */
export type BotWishEdit = { old: string; next: string }

/** The whole text now, and as a yes makes it. */
export type BotWishText = { before: string; after: string }

/** How the wish stands to today's text:
 *  - `there`: the text already has it;
 *  - `changed`: a line it changes is not there as it was;
 *  - `unread`: the text can't be read now. */
export type BotWishFit = 'fits' | 'there' | 'changed' | 'unread'

export type BotWish = {
  id: string
  botId: string
  file: 'soul' | 'memory'
  title: string
  /** The bot's one sentence on what the person wants. */
  why: string
  /** Who asked; null when Orca can't name them. */
  askedBy: string | null
  createdAt: number
  /** `saving`: approved, but Orca can't tell yet whether the text was written. */
  status: 'open' | 'saving' | 'approved' | 'declined'
  /** While nobody has decided. */
  fit?: BotWishFit
}

export type BotWishPage = BotWish & {
  edits: readonly BotWishEdit[]
  /** Absent where a yes would save nothing. */
  text?: BotWishText
  /** What the person saw: every answer sends it back. */
  mark?: string
  /** `by`: null for the bot's owner. */
  decided?: { by: string | null; at: number }
}
