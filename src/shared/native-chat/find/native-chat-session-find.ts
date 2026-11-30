import type { AgentType } from '../../agent-status/contracts/agent-status-types'

/** A place in a chat's matches: the occurrence-th match inside one message. */
export type NativeChatFindPosition = { entryId: string; occurrence: number }

export type NativeChatFindInput = {
  query: string
  /** An indexed result's provider ID or the exact record start for a provider without IDs. */
  messageAnchor?: string | number
  /** Provider session that supplied the indexed message, when opening a structured chat. */
  sourceSessionId?: string
  /** Where stepping starts, such as the match on screen or a search result's message. */
  start?: NativeChatFindPosition
  /** Steps from `start` (or the first match), wrapping. */
  offset?: number
  /** An absolute match index; wins over start and offset. */
  index?: number
}

export type NativeChatFindNavigationEntry = {
  entryId: string
  count: number
  /** Index of this message's first match among all matches. */
  startIndex: number
}

export type NativeChatFindResult = {
  totalMatches: number
  activeIndex: number
  /** Messages with matches around the selected one, so nearby steps need no host call. */
  navigation: NativeChatFindNavigationEntry[]
  match: NativeChatFindPosition | null
  /** The selected message when the indexed text has no highlightable occurrence. */
  anchorEntryId?: string
}

/** A search of one chat's whole history on the host that owns it. */
export type NativeChatFindArgs = {
  agent: AgentType
  sessionId: string
  transcriptPath?: string
  input: NativeChatFindInput
}

/** `unsupported`: this chat's history is not searchable on its host; the bar searches what is drawn. */
export type NativeChatFindOutcome = NativeChatFindResult | { unsupported: true } | { error: string }

/** One searchable message and how many times it holds the query, in chat order. */
export type NativeChatFindDocument = { entryId: string; count: number; recordOffset?: number }

const NAVIGATION_ENTRIES = 17

export function selectNativeChatFindMatch(
  documents: readonly NativeChatFindDocument[],
  input: Pick<NativeChatFindInput, 'start' | 'offset' | 'index' | 'messageAnchor'>
): NativeChatFindResult {
  let totalMatches = 0
  let matchedDocuments = 0
  let startIndex = 0
  let anchored: NativeChatFindDocument | undefined
  for (const document of documents) {
    if (
      !anchored &&
      input.messageAnchor !== undefined &&
      (document.entryId === input.messageAnchor || document.recordOffset === input.messageAnchor)
    ) {
      anchored = document
      startIndex = totalMatches
    } else if (input.messageAnchor === undefined && document.entryId === input.start?.entryId) {
      startIndex = totalMatches + Math.min(input.start.occurrence, document.count)
    }
    matchedDocuments += Number(document.count > 0)
    totalMatches += document.count
  }
  if (totalMatches === 0 || (input.messageAnchor !== undefined && !anchored?.count)) {
    return {
      totalMatches,
      activeIndex: -1,
      navigation: [],
      match: null,
      ...(anchored ? { anchorEntryId: anchored.entryId } : {})
    }
  }
  const wrap = (index: number): number => ((index % totalMatches) + totalMatches) % totalMatches
  const activeIndex =
    input.index === undefined
      ? wrap(startIndex + (input.offset ?? 0))
      : Math.min(input.index, totalMatches - 1)
  let cursor = 0
  let before = 0
  while (before + documents[cursor]!.count <= activeIndex) {
    before += documents[cursor++]!.count
  }
  const match = { entryId: documents[cursor]!.entryId, occurrence: activeIndex - before }
  const navigation: NativeChatFindNavigationEntry[] = []
  if (matchedDocuments <= NAVIGATION_ENTRIES) {
    cursor = 0
    before = 0
  } else {
    let back = NAVIGATION_ENTRIES >> 1
    while (back > 0) {
      cursor = cursor === 0 ? documents.length - 1 : cursor - 1
      const count = documents[cursor]!.count
      if (count > 0) {
        back--
        before = wrap(before - count)
      }
    }
  }
  while (navigation.length < Math.min(matchedDocuments, NAVIGATION_ENTRIES)) {
    const { entryId, count } = documents[cursor]!
    if (count > 0) {
      navigation.push({ entryId, count, startIndex: before })
      before = wrap(before + count)
    }
    cursor = cursor + 1 === documents.length ? 0 : cursor + 1
  }
  return { totalMatches, activeIndex, navigation, match }
}

/** The match `delta` steps from `activeIndex`, when the result's navigation holds it. */
export function stepNativeChatFindLocally(
  result: NativeChatFindResult,
  activeIndex: number,
  delta: number
): { activeIndex: number; match: NativeChatFindPosition } | null {
  const total = result.totalMatches
  if (total <= 0) {
    return null
  }
  const next = (((activeIndex + delta) % total) + total) % total
  const entry = result.navigation.find(
    (candidate) => next >= candidate.startIndex && next < candidate.startIndex + candidate.count
  )
  return entry
    ? { activeIndex: next, match: { entryId: entry.entryId, occurrence: next - entry.startIndex } }
    : null
}
