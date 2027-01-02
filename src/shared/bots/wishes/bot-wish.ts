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
  /** `told`: somebody who decides wrote to the bot, whose new version is awaited. `saving`: approved, but
   *  Orca can't tell yet whether the text was written. */
  status: 'open' | 'told' | 'saving' | 'approved' | 'declined'
  /** While nobody has decided. */
  fit?: BotWishFit
}

export type BotWishPage = BotWish & {
  edits: readonly BotWishEdit[]
  /** Of a `changed` line, where approved wishes since then say what it became and for whom. */
  today?: { line: string; askedBy: string | null }
  /** Absent where a yes would save nothing; with `today`, a yes puts the wish in that line's place. */
  text?: BotWishText
  /** What the person saw: every answer sends it back. */
  mark?: string
  /** Of a `told` request; no words: the bot is to combine both texts. */
  told?: { words: string | null; by: string | null; at: number }
  /** `by`: null for the bot's owner. */
  decided?: { by: string | null; at: number }
}

/** What a request may be: more than this can't be shown on one page. */
export const BOT_WISH_LIMITS = { title: 25, why: 120, text: 20_000 }

/** What the bot hears of its `orca bot change`. */
export type BotWishAsked =
  /** Everybody who wrote may change the bot, so it saves the change itself, as ever. */
  | { kind: 'allowed' }
  /** `again`: the same person's same request was already waiting. `approvers`: by name, where the bot may say them. */
  | { kind: 'asked'; id: string; again: boolean; approvers: string[] }
