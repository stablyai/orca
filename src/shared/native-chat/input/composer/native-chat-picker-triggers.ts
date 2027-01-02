import type { NativeChatPickerItem } from './native-chat-picker-items'
import { foldSearchText } from '../../../locale-lowercase-index'
import {
  includesComposedSearchText,
  toComposedSearchQuery
} from '../../../quick-open/quick-open-path-search'

// `/` is the composer's trigger for every agent. A draft-leading slash is the one
// that can dispatch; elsewhere it opens after whitespace, or CJK plus an ASCII letter/digit, and
// allows native `skill:` namespaces while ordinary file paths stay prose.
const CJK_SLASH_PRECEDING_SOURCE = String.raw`[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u30fc\uff0c\u3002\uff01\uff1f\u3001\uff1a\uff1b\uff08\uff09\u3010\u3011\u300a\u300b\u300c\u300d\u300e\u300f\u201c\u201d\u2018\u2019\u2026\u2014]`
const SLASH_TOKEN_BOUNDARY_BEFORE = new RegExp(
  String.raw`(?:\s|${CJK_SLASH_PRECEDING_SOURCE})$`,
  'u'
)
export const LEADING_SLASH_TRIGGER = /^\/(\S*)$/
export const MID_PROMPT_SLASH_TRIGGER = new RegExp(
  String.raw`\/((?<=\s\/)(?:skill:\S*|[^\s/]*)|(?<=${CJK_SLASH_PRECEDING_SOURCE}\/)(?:skill:[A-Za-z0-9_.:/-]{0,194}|[A-Za-z0-9][A-Za-z0-9_:-]{0,199}))$`,
  'u'
)

/** True when `/` at `slashIndex` begins a slash token (start, after whitespace, or after CJK). */
export function isSlashTokenBoundaryBefore(text: string, slashIndex: number): boolean {
  return (
    slashIndex === 0 ||
    SLASH_TOKEN_BOUNDARY_BEFORE.test(text.slice(Math.max(0, slashIndex - 2), slashIndex))
  )
}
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
