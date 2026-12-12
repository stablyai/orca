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
  const after = draft.slice(caret)
  const rest =
    query === ''
      ? ''
      : item.kind === 'prompt'
        ? promptLabelRest(item.matchKey, query, after)
        : nameRest(item, query, after)
  const nameEnd = caret + rest.length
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

const NAME_RUN = /[\p{L}\p{M}\p{N}_:-]+/gu
const LEADING_NAME_RUN = new RegExp(`^${NAME_RUN.source}`, 'u')

function nameRest(
  item: Exclude<NativeChatPickerItem, { kind: 'prompt' }>,
  query: string,
  after: string
): string {
  const rest = after.match(LEADING_NAME_RUN)?.[0] ?? ''
  const typedName = toComposedSearchQuery(`${query}${rest}`)
  const names = [item.token.slice(1), ...(item.kind === 'command' ? (item.aliases ?? []) : [])]
  // Composed too, so an item listed for its decomposed (NFD) name still absorbs the typed rest.
  return names.some((name) => includesComposedSearchText(name.toLowerCase(), typedName)) ? rest : ''
}

// A label can hold punctuation (`Review.v2`); punctuation and mentions past the label stay put.
// Cut only after a whole word, so a word that runs past the label stays whole.
function promptLabelRest(matchKey: string, query: string, after: string): string {
  const run = after.match(/^\S*/)?.[0] ?? ''
  const ends = [...run.matchAll(NAME_RUN)].map((word) => word.index + word[0].length)
  let rest = ''
  for (const end of [...ends, run.length]) {
    if (!matchKey.includes(nativeChatPromptMatchKey(`${query}${run.slice(0, end)}`))) {
      break
    }
    rest = run.slice(0, end)
  }
  return rest
}
