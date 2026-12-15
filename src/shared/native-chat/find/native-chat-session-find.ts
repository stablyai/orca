/** A Find request over a chat's settled stored messages; sequences place rows in the transcript. */
export type NativeChatFindInput = {
  query: string
  /** The drawn rows' sequences: the host lists every row it searches between them. */
  range?: { from: number; to: number }
  /** Start at the first match at or after this sequence, wrapping to the top. */
  anchor?: number
  /** Answer the match at this host index instead of the anchor's. */
  index?: number
  /** Stop at the anchor's first match, leaving the count for a second request. */
  firstOnly?: true
  /** Fold quote variants and ς with σ, as the renderer's highlights do; older hosts reject it. */
  foldSearchVariants?: true
  showMailJson?: true
}

export type NativeChatFindEntry = {
  itemId: string
  sequence: number
  count: number
  startIndex: number
}

/** `index` is -1 while the count is incomplete. */
export type NativeChatFindHit = {
  itemId: string
  sequence: number
  occurrence: number
  index: number
}

export type NativeChatFindResult = {
  totalMatches: number
  complete: boolean
  match: NativeChatFindHit | null
  /** Matches in rows before `range.from`. */
  before: number
  covered: NativeChatFindEntry[]
}
