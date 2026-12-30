// Summarize categories in first-use order using the same vocabulary as glyphs so headers and icons agree.

import {
  isShellActivityToolCall,
  nativeChatToolCategory,
  type NativeChatToolCategory,
  type NativeChatToolCategoryCall
} from './native-chat-tool-icon'
import { nativeChatCommandRow, type NativeChatCommandRow } from './native-chat-command-row'
import { withoutCompanionDiffs } from './native-chat-companion-diff'
import {
  isToolCallBlock,
  type NativeChatBlock,
  type NativeChatToolCallBlock
} from '../native-chat-types'

export type NativeChatToolRunClause = {
  category: NativeChatToolCategory
  count: number
}

/** Count categories in first-use order so the sentence follows the work, not count ranking. */
export function nativeChatToolRunClauses(
  calls: readonly NativeChatToolCategoryCall[]
): NativeChatToolRunClause[] {
  const counts = new Map<NativeChatToolCategory, number>()
  for (const call of calls) {
    const category = nativeChatToolCategory(call.name, call.mcpIdentity, call.input) ?? 'other'
    counts.set(category, (counts.get(category) ?? 0) + 1)
  }
  return [...counts].map(([category, count]) => ({ category, count }))
}

// Only these languages start a mid-sentence clause lowercase; German nouns and others keep their casing.
const LOWERCASE_CONTINUATION_LANGUAGES = new Set(['en', 'es', 'fr', 'pt', 'ru', 'tr', 'vi'])

export function continueNativeChatToolRunClause(clause: string, locale: string): string {
  return LOWERCASE_CONTINUATION_LANGUAGES.has(locale.split('-')[0].toLowerCase())
    ? `${clause.charAt(0).toLocaleLowerCase(locale)}${clause.slice(1)}`
    : clause
}

/** Capitalize only the first clause; locale-lowercase later first characters while preserving internal acronyms. */
function joinNativeChatToolRunClauses(
  clauses: readonly string[],
  format: {
    continuation?: (clause: string) => string
    pair: (first: string, second: string) => string
    list: (leading: readonly string[], last: string) => string
  }
): string {
  const continued = clauses.map((clause, index) =>
    index === 0 || clause.length === 0
      ? clause
      : format.continuation
        ? format.continuation(clause)
        : `${clause[0].toLocaleLowerCase()}${clause.slice(1)}`
  )
  if (continued.length === 0) {
    return ''
  }
  if (continued.length === 1) {
    return continued[0]
  }
  if (continued.length === 2) {
    return format.pair(continued[0], continued[1])
  }
  return format.list(continued.slice(0, -1), continued.at(-1) ?? '')
}

export type NativeChatToolRunSentenceWords = {
  continuation?: (clause: string) => string
  clause: (category: NativeChatToolCategory, count: number, live: boolean) => string
  pair: (first: string, second: string) => string
  list: (leading: readonly string[], last: string) => string
}

/** The command of a run that is one shell call; null for any other run. */
export function nativeChatLoneRunCommand(
  blocks: readonly NativeChatBlock[]
): (NativeChatCommandRow & { call: NativeChatToolCallBlock }) | null {
  const calls = withoutCompanionDiffs(blocks.filter(isToolCallBlock))
  const [call] = calls
  if (!call || calls.length !== 1 || !isShellActivityToolCall(call)) {
    return null
  }
  const row = nativeChatCommandRow(call.name, call.input)
  return row && { ...row, call }
}

/** The one line a run reads as: past tense once settled, present while live. */
export function nativeChatToolRunSentence(
  blocks: readonly NativeChatBlock[],
  { live = false }: { live?: boolean },
  words: NativeChatToolRunSentenceWords
): string | null {
  const calls = withoutCompanionDiffs(blocks.filter(isToolCallBlock))
  if (calls.length === 0) {
    return null
  }
  return joinNativeChatToolRunClauses(
    nativeChatToolRunClauses(calls).map(({ category, count }) =>
      words.clause(category, count, live)
    ),
    words
  )
}
