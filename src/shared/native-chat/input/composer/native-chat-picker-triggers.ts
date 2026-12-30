import type { NativeChatPickerItem } from './native-chat-picker-items'
import { foldSearchText } from '../../../locale-lowercase-index'
import {
  includesComposedSearchText,
  toComposedSearchQuery
} from '../../../quick-open/quick-open-path-search'

// `/` is the composer's trigger for every agent. A draft-leading slash is the one
// that can dispatch; elsewhere the token starts after whitespace and its query
// allows native `skill:` namespaces while ordinary file paths stay prose.
export const LEADING_SLASH_TRIGGER = /^\/(\S*)$/
export const MID_PROMPT_SLASH_TRIGGER = /\s\/(skill:\S*|[^\s/]*)$/
// An agent whose skills carry their own sigil (Codex `$`) also opens its skills alone on it.
const SKILL_SIGIL_TRIGGER = /(?:^|\s)\$(\S*)$/
const COMMON_ENV_VARS = new Set(
  'PATH HOME USER SHELL PWD TMPDIR TEMP TMP LANG TERM XDG_CONFIG_HOME'.split(' ')
)
// Skill names and localized display names can be non-ASCII; shell forms start with punctuation or digits.
const LEADING_SKILL_NAME = /^[\p{L}\p{M}\p{N}_:-]*/u
const LEADING_ASCII_NAME = /^[\w:-]*/
// Ends on a name character, so punctuation typed after the name stays.
const LEADING_PUNCTUATED_NAME = /^\S*[\p{L}\p{M}\p{N}_:-]/u

/** Match caret $ skill queries, excluding shell forms ($HOME, $5, $(pwd), $?) as Codex does. */
export function matchSkillSigil(before: string): string | null {
  const query = before.match(SKILL_SIGIL_TRIGGER)?.[1] ?? null
  // A bare `$` still opens the full list.
  if (!query) {
    return query
  }
  const name = query.match(LEADING_SKILL_NAME)?.[0] ?? ''
  if (name === '' || name === '_' || /^[-\d]/.test(name)) {
    return null
  }
  // Why: a lowercase spelling stays a skill, so a skill named `home` still completes.
  return COMMON_ENV_VARS.has(query.match(LEADING_ASCII_NAME)?.[0] ?? '') ? null : query
}

/** Replace the trigger and the rest of its name with the agent-native item token. */
export function applyPickerSuggestion(
  draft: string,
  caret: number,
  item: NativeChatPickerItem
): { draft: string; caret: number; insertedToken: string; replacedEnd: number } {
  const before = draft.slice(0, caret)
  const slashMatch = before.match(LEADING_SLASH_TRIGGER) ?? before.match(MID_PROMPT_SLASH_TRIGGER)
  const query = slashMatch?.[1] ?? (item.kind === 'skill' ? matchSkillSigil(before) : null)
  if (query === null) {
    return { draft, caret, insertedToken: '', replacedEnd: caret }
  }
  const tokenStart = before.length - query.length - 1
  // Absorb the rest of a typed name the picked name or alias contains, plus one space.
  const names = [item.token.slice(1)]
  if (item.kind === 'command') {
    names.push(...(item.aliases ?? []))
  } else if (item.displayName) {
    names.push(item.displayName)
  }
  // Composed too, so an item listed for its decomposed (NFD) name still absorbs the typed rest.
  const completesName = (rest: string): boolean => {
    const typedName = toComposedSearchQuery(foldSearchText(`${query}${rest}`))
    return names.some((name) => includesComposedSearchText(foldSearchText(name), typedName))
  }
  // Longest run first: a name can hold quotes, and Chinese prose can follow it with no space between.
  const rest =
    query === ''
      ? undefined
      : [LEADING_PUNCTUATED_NAME, LEADING_SKILL_NAME, LEADING_ASCII_NAME]
          .map((pattern) => draft.slice(caret).match(pattern)?.[0] ?? '')
          .find(completesName)
  const nameEnd = caret + (rest?.length ?? 0)
  const replacedEnd = nameEnd + (draft[nameEnd] === ' ' ? 1 : 0)
  const nextBefore = `${before.slice(0, tokenStart)}${item.token} `
  return {
    draft: nextBefore + draft.slice(replacedEnd),
    caret: nextBefore.length,
    insertedToken: item.token,
    replacedEnd
  }
}
