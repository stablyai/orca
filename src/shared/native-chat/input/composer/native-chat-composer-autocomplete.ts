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

// Room member names are short; a longer run after `@` is prose.
const MAX_SPACED_MENTION = 64

// CJK prose often has no spaces. Keep word-internal @ in emails, package versions and paths literal.
const MENTION_TRIGGER =
  /(?<![^\s\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}ー，。！？、：；（）【】《》「」『』“”‘’…—])@/gu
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

/** Puts a picked reference over `draft[from, to)`, after its `mentionLead`. */
export function replaceMentionRange(
  draft: string,
  from: number,
  to: number,
  token: string
): { draft: string; caret: number } {
  const before = `${draft.slice(0, from)}${mentionLead(draft, from)}${token} `
  return { draft: before + draft.slice(to).replace(/^ /, ''), caret: before.length }
}

export function applyMentionSuggestion(
  draft: string,
  caret: number,
  path: string,
  token = formatNativeChatFileReference(path),
  mentionNameMatches?: (query: string) => boolean
): { draft: string; caret: number } {
  const match = matchMentionTrigger(draft.slice(0, caret), mentionNameMatches)
  return match ? replaceMentionRange(draft, match.start, caret, token) : { draft, caret }
}
