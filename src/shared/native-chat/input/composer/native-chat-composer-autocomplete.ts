import type { DiscoveredSkill } from '../../../skills/discovery/skills'
import {
  includesComposedSearchText,
  toComposedSearchQuery
} from '../../../quick-open/quick-open-path-search'
import { groupedBy } from '../../../collections/grouped-by'
import { formatNativeChatFileReference } from './agent-image-paste'
import { skillDirectoryName } from './native-chat-reported-skill'
import type { NativeChatAgentProfile } from '../commands/native-chat-agent-profiles'
import type {
  NativeChatSessionSkill,
  SlashCommandSuggestion
} from '../commands/native-chat-slash-commands'
import {
  buildNativeChatPickerItems,
  type NativeChatPickerItem,
  type ScannedPickerSkill,
  type NativeChatSkillDiscoverySnapshot
} from './native-chat-picker-items'
import {
  LEADING_SLASH_TRIGGER,
  MID_PROMPT_SLASH_TRIGGER,
  matchSkillSigil
} from './native-chat-picker-triggers'

type PickerAutocomplete = {
  query: string
  items: NativeChatPickerItem[]
  triggerKey: string
  /** `$` lists only the skills of an agent whose skills carry that sigil. */
  prefix: '/' | '$'
  /** Only a draft-leading `/command` reaches the agent as a command. */
  dispatchable: boolean
  grouped: boolean
  commandsEnabled: boolean
  skillsEnabled: boolean
  skillStatus: NativeChatSkillDiscoverySnapshot['status']
  skillErrorKind?: NativeChatSkillDiscoverySnapshot['errorKind']
  /** The host is checking for skills added since its last list, so an empty filter may fill in. */
  skillsChecking?: boolean
}

export type ComposerAutocomplete =
  | { mode: 'none' }
  | ({ mode: 'slash' } & PickerAutocomplete)
  | { mode: 'mention'; query: string; triggerKey: string }

const EMPTY_DISCOVERY: NativeChatSkillDiscoverySnapshot = { status: 'ready', skills: [] }

/** Whether the caret sits in a token that needs the skill catalog loaded. */
export function isSkillPickerTriggered(
  before: string,
  profile: NativeChatAgentProfile | null
): boolean {
  if (!profile) {
    return false
  }
  return (
    LEADING_SLASH_TRIGGER.test(before) ||
    MID_PROMPT_SLASH_TRIGGER.test(before) ||
    (profile.skillPrefix === '$' && matchSkillSigil(before) !== null)
  )
}

export function deriveComposerAutocomplete(
  draft: string,
  caret: number,
  agentCommands: readonly SlashCommandSuggestion[],
  skills: readonly DiscoveredSkill[] = [],
  profile: NativeChatAgentProfile | null = null,
  discovery: NativeChatSkillDiscoverySnapshot = { ...EMPTY_DISCOVERY, skills },
  dismissedTriggerKey: string | null = null,
  sessionSkills?: readonly NativeChatSessionSkill[],
  acceptsCommandText?: (text: string) => boolean,
  mentionNameMatches?: (query: string) => boolean
): ComposerAutocomplete {
  const before = draft.slice(0, caret)
  const leadingMatch = before.match(LEADING_SLASH_TRIGGER)
  if (leadingMatch) {
    return deriveSlashAutocomplete(
      '/',
      leadingMatch[1],
      0,
      agentCommands,
      profile,
      discovery,
      dismissedTriggerKey,
      sessionSkills,
      acceptsCommandText
    )
  }
  // Mid-prompt slash tokens use the command menu without dispatch; dollar tokens open the agent’s skills-only menu.
  const sigilQuery = profile?.skillPrefix === '$' ? matchSkillSigil(before) : null
  const midQuery =
    sigilQuery ??
    (profile || (sessionSkills?.length ?? 0) > 0
      ? before.match(MID_PROMPT_SLASH_TRIGGER)?.[1]
      : undefined)
  const midPrefix = sigilQuery !== null ? '$' : '/'
  const midPosition = before.length - (midQuery?.length ?? 0) - 1
  const midPrompt = (): ComposerAutocomplete =>
    midQuery === undefined
      ? { mode: 'none' }
      : deriveSlashAutocomplete(
          midPrefix,
          midQuery,
          midPosition,
          midPrefix === '$' ? [] : agentCommands,
          profile,
          discovery,
          dismissedTriggerKey,
          sessionSkills,
          acceptsCommandText
        )
  const mention = matchMentionTrigger(before, mentionNameMatches)
  if (mention) {
    // A new `/` or `$` token after a spaced name opens its own menu when this agent has one;
    // otherwise it stays part of the name (`@costs $` still finds "Costs $ team").
    if (/\s[/$]\S*$/.test(mention.query) && midQuery !== undefined) {
      // Escape on that menu closes autocomplete; it doesn't bring the mention list back.
      if (dismissedTriggerKey === `${midPrefix}:${String(midPosition)}`) {
        return { mode: 'none' }
      }
      const menu = midPrompt()
      if (menu.mode !== 'none') {
        return menu
      }
    }
    const triggerKey = `@:${mention.start}`
    return dismissedTriggerKey === triggerKey
      ? { mode: 'none' }
      : { mode: 'mention', query: mention.query, triggerKey }
  }
  return midPrompt()
}

function deriveSlashAutocomplete(
  prefix: '/' | '$',
  query: string,
  triggerPosition: number,
  agentCommands: readonly SlashCommandSuggestion[],
  profile: NativeChatAgentProfile | null,
  discovery: NativeChatSkillDiscoverySnapshot,
  dismissedTriggerKey: string | null,
  sessionSkills: readonly NativeChatSessionSkill[] | undefined,
  acceptsCommandText?: (text: string) => boolean
): ComposerAutocomplete {
  const triggerKey = `${prefix}:${triggerPosition}`
  if (dismissedTriggerKey === triggerKey) {
    return { mode: 'none' }
  }
  // Native reports establish availability independently of optional disk scanning.
  const skillsEnabled = profile !== null || (sessionSkills?.length ?? 0) > 0
  const items = pickerItems({
    prefix,
    query,
    leading: triggerPosition === 0,
    agentCommands,
    profile,
    skills: discovery.skills,
    sessionSkills,
    acceptsCommandText
  })
  return {
    mode: 'slash',
    query,
    triggerKey,
    prefix,
    dispatchable: prefix === '/' && triggerPosition === 0,
    grouped: skillsEnabled && prefix === '/',
    commandsEnabled: agentCommands.length > 0,
    skillsEnabled,
    items,
    skillStatus:
      profile !== null && sessionSkills === undefined
        ? discovery.status === 'idle'
          ? 'loading'
          : discovery.status
        : 'ready',
    ...(profile !== null && sessionSkills === undefined && discovery.errorKind
      ? { skillErrorKind: discovery.errorKind }
      : {})
  }
}

type PickerCatalog = {
  /** The token starts the draft, the only place an MCP prompt runs from. */
  leading: boolean
  agentCommands: readonly SlashCommandSuggestion[]
  profile: NativeChatAgentProfile | null
  skills: readonly DiscoveredSkill[]
  sessionSkills: readonly NativeChatSessionSkill[] | undefined
  acceptsCommandText?: (text: string) => boolean
}

function pickerItems({
  leading,
  agentCommands,
  profile,
  skills,
  sessionSkills,
  acceptsCommandText,
  ...menu
}: PickerCatalog & {
  prefix: '/' | '$'
  query: string
  limit?: number
}): NativeChatPickerItem[] {
  return buildNativeChatPickerItems(
    agentCommands,
    nativeChatPickerScannedSkills(profile, skills),
    menu.query,
    profile?.skillPrefix ?? '/',
    leading ? sessionSkills : sessionSkills?.filter((skill) => !skill.mcp),
    menu.limit,
    menu.prefix,
    acceptsCommandText
  )
}

/** Everything the menu on the agent's skill sigil could list, by what a pick inserts. */
export function nativeChatPickerItemsByToken(
  catalog: PickerCatalog
): ReadonlyMap<string, readonly NativeChatPickerItem[]> {
  const prefix = catalog.profile?.skillPrefix ?? '/'
  const items = pickerItems({
    ...catalog,
    agentCommands: prefix === '$' ? [] : catalog.agentCommands,
    prefix,
    query: '',
    limit: Infinity
  })
  return groupedBy(items, ({ token }) => token)
}

/** Match the invocation names used in the agent's session report. */
export function nativeChatPickerScannedSkills(
  profile: NativeChatAgentProfile | null,
  skills: readonly DiscoveredSkill[]
): readonly ScannedPickerSkill[] {
  if (!profile) {
    return []
  }
  const namePrefix = profile.skillNamePrefix ?? ''
  return skills.map((skill) => {
    const name = `${namePrefix}${skill.invocationName ?? pluginSkillName(skill) ?? skill.name}`
    if (skill.invocationName && profile.skillIdFromDirectory) {
      return { ...skill, name, displayName: skill.name }
    }
    return name === skill.name ? skill : { ...skill, name }
  })
}

// Claude names a plugin skill by its folder, not its frontmatter, under the plugin's namespace.
function pluginSkillName(skill: DiscoveredSkill): string | null {
  const folder = skillDirectoryName(skill)
  return skill.pluginName && folder ? `${skill.pluginName}:${folder}` : null
}

/** Replacing across an entire dismissed token starts a new occurrence; typing/deleting within it does not. */
export function editReplacesTriggerToken(
  previous: string,
  next: string,
  triggerKey: string
): boolean {
  const triggerPosition = Number.parseInt(triggerKey.slice(triggerKey.indexOf(':') + 1), 10)
  if (!Number.isFinite(triggerPosition) || previous === next) {
    return false
  }
  let commonPrefix = 0
  const maxPrefix = Math.min(previous.length, next.length)
  while (commonPrefix < maxPrefix && previous[commonPrefix] === next[commonPrefix]) {
    commonPrefix += 1
  }
  let commonSuffix = 0
  while (
    commonSuffix < previous.length - commonPrefix &&
    commonSuffix < next.length - commonPrefix &&
    previous[previous.length - 1 - commonSuffix] === next[next.length - 1 - commonSuffix]
  ) {
    commonSuffix += 1
  }
  const removed = previous.length - commonPrefix - commonSuffix
  const inserted = next.length - commonPrefix - commonSuffix
  if (removed === 0 || inserted === 0) {
    return false
  }
  let tokenEnd = triggerPosition + 1
  while (tokenEnd < previous.length && !/\s/.test(previous[tokenEnd])) {
    tokenEnd += 1
  }
  return commonPrefix < tokenEnd && previous.length - commonSuffix > triggerPosition
}

// Room member names are short; a longer run after `@` is prose.
const MAX_SPACED_MENTION = 64

// CJK prose often has no spaces. Keep word-internal @ in emails, package versions and paths literal.
// The CJK punctuation is escaped because the server bundle allows only ASCII in a regex.
const MENTION_TRIGGER =
  /(?<![^\s\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u30fc\uff0c\u3002\uff01\uff1f\u3001\uff1a\uff1b\uff08\uff09\u3010\u3011\u300a\u300b\u300c\u300d\u300e\u300f\u201c\u201d\u2018\u2019\u2026\u2014])@/gu
const MENTION_TRIGGER_AT = new RegExp(MENTION_TRIGGER.source, 'uy')

export function isMentionTriggerAt(value: string, at: number): boolean {
  MENTION_TRIGGER_AT.lastIndex = at
  // A sticky regex reads a negative or NaN lastIndex as 0.
  return value[at] === '@' && MENTION_TRIGGER_AT.test(value)
}

const LAST_WHITESPACE = /\s\S*$/
const RUN_SCAN_CHUNK = 256

// Scans back in chunks so a keystroke reads only the trailing whitespace-free run, not the draft.
function runStartBefore(text: string, end: number): number {
  for (let to = end; to > 0; to -= RUN_SCAN_CHUNK) {
    const from = Math.max(0, to - RUN_SCAN_CHUNK)
    const space = LAST_WHITESPACE.exec(text.slice(from, to))
    if (space) {
      return from + space.index + 1
    }
  }
  return 0
}

// Later `@`s in the same unspaced run belong to the first one's query, e.g. @assets/图标@2x.
function firstMentionTriggerInRun(text: string, end: number): number {
  MENTION_TRIGGER.lastIndex = runStartBefore(text, end)
  const trigger = MENTION_TRIGGER.exec(text)
  return trigger && trigger.index < end ? trigger.index : -1
}

/** The `@` token before the caret: one word, or several while `nameMatches` says a pickable room
 *  member's name still matches them (`@eng n`). A space after a completed name ends the suggestion. */
export function matchMentionTrigger(
  before: string,
  nameMatches?: (query: string) => boolean
): { query: string; start: number } | null {
  const single = firstMentionTriggerInRun(before, before.length)
  if (single !== -1) {
    return { query: before.slice(single + 1), start: single }
  }
  if (!nameMatches) {
    return null
  }
  const lastAt = before.lastIndexOf('@')
  const start = lastAt === -1 ? -1 : firstMentionTriggerInRun(before, lastAt + 1)
  const query = before.slice(start + 1)
  if (
    start === -1 ||
    query.length > MAX_SPACED_MENTION ||
    !/^[^\s][^\n]*$/.test(query) ||
    !nameMatches(query)
  ) {
    return null
  }
  return { query, start }
}

/** Agents only read `@path` after whitespace, so a reference picked right after a word (unspaced
 *  CJK prose) gets a space before it. */
export function mentionLead(draft: string, from: number): string {
  return from > 0 && !/\s/.test(draft[from - 1]) ? ' ' : ''
}

export function spacedMention(token: string): string {
  return token.endsWith('\t') ? token : `${token} `
}

function mentionReplaceEnd(draft: string, to: number, token: string): number {
  return draft[to] === ' ' || (token.endsWith('\t') && draft[to] === '\t') ? to + 1 : to
}

// The rest of a typed name, without the punctuation that ends it.
const TYPED_NAME_REST = /^[^\s,;:，。、；：！？）】》」』”’]*[\p{L}\p{M}\p{N}_/\\]/u
const NAME_GOES_ON = /^(?:[/\\]|[.,[(@-]*\w)/

// The file list also reads `\` as `/`. `İ` would lowercase to two characters and shift offsets.
const comparableName = (name: string): string =>
  name.replaceAll('İ', 'i').toLowerCase().replaceAll('\\', '/')

/** Past `to` when the caret sat inside a name the picked one contains whole, as the `/` menu does. */
function typedNameEnd(draft: string, from: number, to: number, picked: readonly string[]): number {
  const query = comparableName(draft.slice(from + 1, to)).replace(/^\.\//, '')
  if (!query) {
    return to
  }
  const names = picked.map(comparableName)
  // Bounds a huge unspaced draft; a decomposed (NFD) name is up to four times as long.
  const after = draft.slice(to, to + 4 * Math.max(...names.map((name) => name.length)) + 1)
  const typedAfter = comparableName(after)
  // Typed to its very end, a name may hold spaces and punctuation or run into CJK prose.
  for (const name of names) {
    for (let at = name.indexOf(query); at !== -1; at = name.indexOf(query, at + 1)) {
      const tail = name.slice(at + query.length)
      if (
        /^\S/.test(tail) &&
        typedAfter.startsWith(tail) &&
        !NAME_GOES_ON.test(after.slice(tail.length))
      ) {
        return to + tail.length
      }
    }
  }
  const rest = TYPED_NAME_REST.exec(after)?.[0] ?? ''
  const typedName = toComposedSearchQuery(`${query}${comparableName(rest)}`)
  return !NAME_GOES_ON.test(after.slice(rest.length)) &&
    names.some((name) => includesComposedSearchText(name, typedName))
    ? to + rest.length
    : to
}

/** Puts a picked reference over `draft[from, to)` and the rest of its typed name, after its
 *  `mentionLead`. */
export function replaceMentionRange(
  draft: string,
  from: number,
  to: number,
  token: string,
  path: string
): { draft: string; caret: number; replacedEnd: number } {
  const before = `${draft.slice(0, from)}${mentionLead(draft, from)}${spacedMention(token)}`
  // Only the name in a bot's `[Bot: Name](id)` or an agent's `@Name (Orca agent id)` is typed.
  const [name] = token
    .trimEnd()
    .replace(/^\[Bot: /, '')
    .split(/\]\(| \(Orca agent /, 1)
  const nameEnd = typedNameEnd(draft, from, to, [path, name.replace(/\\([[\]\\])/g, '$1')])
  const replacedEnd = mentionReplaceEnd(draft, nameEnd, token)
  return { draft: before + draft.slice(replacedEnd), caret: before.length, replacedEnd }
}

export function applyMentionSuggestion(
  draft: string,
  caret: number,
  path: string,
  token = formatNativeChatFileReference(path),
  mentionNameMatches?: (query: string) => boolean
): { draft: string; caret: number } {
  const match = matchMentionTrigger(draft.slice(0, caret), mentionNameMatches)
  return match ? replaceMentionRange(draft, match.start, caret, token, path) : { draft, caret }
}
