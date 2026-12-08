import type { DiscoveredSkill } from '../../../skills/discovery/skills'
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
  type NativeChatPromptSource,
  type NativeChatSkillDiscoverySnapshot
} from './native-chat-picker-items'
import {
  LEADING_SLASH_TRIGGER,
  MID_PROMPT_SLASH_TRIGGER,
  matchSkillSigil
} from './native-chat-picker-triggers'
import { nativeChatPromptMatchKey, nativeChatPromptRank } from './native-chat-picker-ranking'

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
  promptsEnabled?: boolean
  /** The chat's remote host has not listed its saved prompts yet, or failed to. */
  promptsHostRead?: 'pending' | 'failed'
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

/** Whether the caret sits in a token that needs the saved prompts loaded. */
export function isPromptPickerTriggered(before: string): boolean {
  return LEADING_SLASH_TRIGGER.test(before) || MID_PROMPT_SLASH_TRIGGER.test(before)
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
  commandAvailable?: (name: string) => boolean,
  mentionNameMatches?: (query: string) => boolean,
  prompts: readonly NativeChatPromptSource[] = []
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
      commandAvailable,
      prompts
    )
  }
  // Mid-prompt slash tokens use the command menu without dispatch; dollar tokens open the agent’s skills-only menu.
  const sigilQuery = profile?.skillPrefix === '$' ? matchSkillSigil(before) : null
  const slashQuery = before.match(MID_PROMPT_SLASH_TRIGGER)?.[1]
  const hasAgentMenu = profile !== null || (sessionSkills?.length ?? 0) > 0
  const slashWordNamesPrompt =
    !hasAgentMenu &&
    slashQuery !== undefined &&
    prompts.some(
      (prompt) => nativeChatPromptRank(nativeChatPromptMatchKey(prompt.label), slashQuery) !== null
    )
  const midQuery = sigilQuery ?? (hasAgentMenu || slashWordNamesPrompt ? slashQuery : undefined)
  const midPrefix = sigilQuery !== null ? '$' : '/'
  const midPosition = before.length - (midQuery?.length ?? 0) - 1
  const midPrompt = (): ComposerAutocomplete =>
    midQuery === undefined
      ? { mode: 'none' }
      : deriveSlashAutocomplete(
          midPrefix,
          midQuery,
          midPosition,
          midPrefix === '$' || slashWordNamesPrompt ? [] : agentCommands,
          profile,
          discovery,
          dismissedTriggerKey,
          sessionSkills,
          commandAvailable,
          prompts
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
  commandAvailable: ((name: string) => boolean) | undefined,
  prompts: readonly NativeChatPromptSource[]
): ComposerAutocomplete {
  const triggerKey = `${prefix}:${triggerPosition}`
  if (dismissedTriggerKey === triggerKey) {
    return { mode: 'none' }
  }
  // Native reports establish availability independently of optional disk scanning.
  const skillsEnabled = profile !== null || (sessionSkills?.length ?? 0) > 0
  const items = buildNativeChatPickerItems(
    agentCommands,
    nativeChatPickerScannedSkills(profile, discovery.skills),
    query,
    profile?.skillPrefix ?? '/',
    triggerPosition === 0 ? sessionSkills : sessionSkills?.filter((skill) => !skill.mcp),
    undefined,
    prefix,
    commandAvailable,
    prompts
  )
  return {
    mode: 'slash',
    query,
    triggerKey,
    prefix,
    dispatchable: prefix === '/' && triggerPosition === 0,
    grouped: (skillsEnabled || prompts.length > 0) && prefix === '/',
    commandsEnabled: agentCommands.length > 0,
    skillsEnabled,
    promptsEnabled: prompts.length > 0 && prefix === '/',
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

/** Scanned names take the agent's prefix so they match the names its session reports. */
export function nativeChatPickerScannedSkills(
  profile: NativeChatAgentProfile | null,
  skills: readonly DiscoveredSkill[]
): readonly DiscoveredSkill[] {
  if (!profile) {
    return []
  }
  const namePrefix = profile.skillNamePrefix ?? ''
  return skills.map((skill) => {
    const name = `${namePrefix}${pluginSkillName(skill) ?? skill.name}`
    return name === skill.name ? skill : { ...skill, name }
  })
}

// Claude names a plugin skill by its folder, not its frontmatter, under the plugin's namespace.
function pluginSkillName(skill: DiscoveredSkill): string | null {
  const folder = skillDirectoryName(skill)
  return skill.pluginName && folder ? `${skill.pluginName}:${folder}` : null
}

/** Whether an edit leaves the caret in the dismissed `/` or `$` token, so its menu stays closed. */
export function editKeepsTriggerDismissed(
  previous: string,
  next: string,
  caret: number,
  triggerKey: string,
  profile: NativeChatAgentProfile | null
): boolean {
  return (
    !editReplacesTriggerToken(previous, next, triggerKey) &&
    composerTriggerKey(next.slice(0, caret), profile) === triggerKey
  )
}

// Keyed by position, not by an open menu: without an agent menu a `/` word opens only on a prompt name.
function composerTriggerKey(before: string, profile: NativeChatAgentProfile | null): string | null {
  if (LEADING_SLASH_TRIGGER.test(before)) {
    return '/:0'
  }
  const sigilQuery = profile?.skillPrefix === '$' ? matchSkillSigil(before) : null
  const query = sigilQuery ?? before.match(MID_PROMPT_SLASH_TRIGGER)?.[1]
  return query === undefined
    ? null
    : `${sigilQuery !== null ? '$' : '/'}:${before.length - query.length - 1}`
}

/** Replacing across an entire dismissed token starts a new occurrence; typing/deleting within it does not. */
function editReplacesTriggerToken(previous: string, next: string, triggerKey: string): boolean {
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

/** The `@` token before the caret: one word, or several while `nameMatches` says a pickable room
 *  member's name still matches them (`@eng n`). A space after a completed name ends the suggestion. */
export function matchMentionTrigger(
  before: string,
  nameMatches?: (query: string) => boolean
): { query: string; start: number } | null {
  const single = before.match(/(?:^|\s)@(\S*)$/)
  if (single) {
    return { query: single[1], start: before.length - single[1].length - 1 }
  }
  if (!nameMatches) {
    return null
  }
  const start = before.lastIndexOf('@')
  const query = before.slice(start + 1)
  if (
    start === -1 ||
    query.length > MAX_SPACED_MENTION ||
    (start > 0 && !/\s/.test(before[start - 1])) ||
    !/^[^\s][^\n]*$/.test(query) ||
    !nameMatches(query)
  ) {
    return null
  }
  return { query, start }
}

export function applyMentionSuggestion(
  draft: string,
  caret: number,
  path: string,
  token = formatNativeChatFileReference(path),
  mentionNameMatches?: (query: string) => boolean
): { draft: string; caret: number } {
  const before = draft.slice(0, caret)
  const after = draft.slice(caret)
  const match = matchMentionTrigger(before, mentionNameMatches)
  if (!match) {
    return { draft, caret }
  }
  const tokenStart = match.start
  const nextBefore = `${before.slice(0, tokenStart)}${token} `
  return { draft: nextBefore + after.replace(/^ /, ''), caret: nextBefore.length }
}
