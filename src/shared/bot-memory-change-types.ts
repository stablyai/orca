export type BotMemoryLineEnding = '\n' | '\r\n' | ''

/** A gap in the retained rows, including blank rows and each neighbour's ending. */
export type BotMemoryExactPlacement = {
  at: number
  before: string | null
  after: string | null
}

/** A fact and the non-blank line it followed (null: the top of the file). */
export type BotMemoryLine = {
  line: string
  after: string | null
  ending?: BotMemoryLineEnding
  exact?: {
    row: number
    occurrence: number
    remaining: number
    placement: number
    /** The next non-blank row; absent only in history written before this identity guard. */
    following?: string | null
  }
}

export type BotMemoryChange = {
  added: BotMemoryLine[]
  removed: BotMemoryLine[]
  match?: 'exact-line'
  /** Shared by adjacent copies; neighbour text is stored once per gap, not once per copy. */
  exactPlacements?: BotMemoryExactPlacement[]
}
