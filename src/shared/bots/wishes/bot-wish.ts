// A wish: somebody asks for a change to a bot's soul or memory, and its owner or a team admin decides.
// Not an item: it has its own list, which only they can read.

/** Whole lines, `\n` between them: an empty `old` adds, an empty `next` removes. */
export type BotWishEdit = { old: string; next: string }

/** The whole text now, and as a yes makes it. */
export type BotWishText = { before: string; after: string }

/** How the wish stands to today's text:
 *  - `replaces`: another approved wish has changed its line since, and a yes replaces that one;
 *  - `there`: the text already has it;
 *  - `changed`: a line it changes is not there as it was;
 *  - `unread`: the text can't be read now. */
export type BotWishFit = 'fits' | 'replaces' | 'there' | 'changed' | 'unread'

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
  /** `told`: the bot got words on it and has not sent a new version. */
  status: 'open' | 'told' | 'approved' | 'declined'
  /** While nobody has decided. */
  fit?: BotWishFit
}

export type BotWishPage = BotWish & {
  edits: readonly BotWishEdit[]
  /** Absent where a yes would save nothing. */
  text?: BotWishText
  /** `replaces`: the line that stands there now, and whose wish it was. */
  today?: { text: string; askedBy: string | null }
  /** What the person saw: every answer sends it back. */
  mark?: string
  /** `words`: null for "combine both"; `by`: null for the bot's owner. */
  told?: { words: string | null; by: string | null; at: number }
  decided?: { by: string | null; at: number }
}
