import type { NativeChatPickerItem } from './native-chat-picker-items'
import {
  includesComposedSearchText,
  toComposedSearchQuery
} from '../../../quick-open/quick-open-path-search'
import { nativeChatPromptMatchKey } from './native-chat-picker-ranking'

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

/** Match caret $ skill queries, excluding shell forms ($HOME, $5, $(pwd), $?) as Codex does. */
export function matchSkillSigil(before: string): string | null {
  const query = before.match(SKILL_SIGIL_TRIGGER)?.[1] ?? null
  // A bare `$` still opens the full list.
  if (!query) {
    return query
  }
  const name = query.match(/^[\w:-]*/)?.[0] ?? ''
  if (name === '' || name === '_' || /^[-\d]/.test(name)) {
    return null
  }
  // Why: a lowercase spelling stays a skill, so a skill named `home` still completes.
  return !/[a-z]/.test(name) && COMMON_ENV_VARS.has(name.toUpperCase()) ? null : query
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
  // Absorb the rest of a typed name the picked name, alias or prompt label contains, plus one space.
  const rest = draft.slice(caret).match(/^[\p{L}\p{M}\p{N}_:-]*/u)?.[0] ?? ''
  const typedName = `${query}${rest}`
  // Composed too, so an item listed for its decomposed (NFD) name still absorbs the typed rest.
  const completesName =
    query !== '' &&
    (item.kind === 'prompt'
      ? item.matchKey.includes(nativeChatPromptMatchKey(typedName))
      : [item.token.slice(1), ...(item.kind === 'command' ? (item.aliases ?? []) : [])].some(
          (name) => includesComposedSearchText(name.toLowerCase(), toComposedSearchQuery(typedName))
        ))
  const nameEnd = caret + (completesName ? rest.length : 0)
  const replacedEnd = nameEnd + (draft[nameEnd] === ' ' ? 1 : 0)
  const inserted = item.kind === 'prompt' ? item.text.trimEnd() : item.token
  // Prompt text is prose, so punctuation typed after it stays attached.
  const separator = item.kind === 'prompt' && /^[,.;:!?)\]}]/.test(draft.slice(nameEnd)) ? '' : ' '
  const nextBefore = `${before.slice(0, tokenStart)}${inserted}${separator}`
  return {
    draft: nextBefore + draft.slice(replacedEnd),
    caret: nextBefore.length,
    insertedToken: inserted,
    replacedEnd
  }
}
