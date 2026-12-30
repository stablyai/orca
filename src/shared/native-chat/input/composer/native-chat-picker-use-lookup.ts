import type { AgentType } from '../../../agent-status/contracts/agent-status-types'
import type { DiscoveredSkill } from '../../../skills/discovery/skills'
import { getNativeChatAgentProfile } from '../commands/native-chat-agent-profiles'
import { nativeChatCommandTokenPosition } from '../commands/native-chat-side-chat-command'
import { nativeChatPickerCommands } from '../commands/native-chat-skill-visibility'
import type {
  NativeChatSessionSkill,
  SlashCommandSuggestion
} from '../commands/native-chat-slash-commands'
import { nativeChatPickerScannedSkills } from './native-chat-composer-autocomplete'
import { buildNativeChatPickerItems, type NativeChatPickerItem } from './native-chat-picker-items'

/** What a chat's `/` menu lists, before the skill scan that completes it. */
export type NativeChatPickerCatalog = {
  agent: AgentType
  agentCommands: readonly SlashCommandSuggestion[]
  sessionSkills?: readonly NativeChatSessionSkill[]
  acceptsCommandText?: (text: string) => boolean
}

/** A row chosen in the menu, or the `/name` or `$name` a message starts with. */
export type NativeChatPickerUseSource = { item: NativeChatPickerItem } | { typedToken: string }

/** The menu's row for a use; null for text that only looks like a name, such as `/etc/hosts`. */
export function findNativeChatPickerUseRow(
  { agent, agentCommands, sessionSkills, acceptsCommandText }: NativeChatPickerCatalog,
  skills: readonly DiscoveredSkill[],
  source: NativeChatPickerUseSource
): NativeChatPickerItem | null {
  const profile = getNativeChatAgentProfile(agent)
  const rows = buildNativeChatPickerItems(
    nativeChatPickerCommands(agent, agentCommands, skills),
    nativeChatPickerScannedSkills(profile, skills),
    '',
    profile?.skillPrefix ?? '/',
    sessionSkills,
    Infinity,
    '/',
    acceptsCommandText
  )
  return (
    ('item' in source ? pickedRow(rows, source.item) : typedRow(rows, source.typedToken)) ?? null
  )
}

function pickedRow(
  rows: readonly NativeChatPickerItem[],
  item: NativeChatPickerItem
): NativeChatPickerItem | undefined {
  const path = item.kind === 'skill' ? item.path : undefined
  return (
    (path ? rows.find((row) => row.kind === 'skill' && row.path === path) : undefined) ??
    rows.find((row) => row.kind === item.kind && row.token === item.token) ??
    rows.find((row) => row.token === item.token)
  )
}

function typedRow(
  rows: readonly NativeChatPickerItem[],
  token: string
): NativeChatPickerItem | undefined {
  return (
    rows.find((row) => row.token === token) ??
    rows.find(
      (row) =>
        row.kind === 'command' &&
        // Orca runs its own commands in any case.
        ((row.orcaOwned && row.token === token.toLowerCase()) ||
          row.aliases?.some((alias) => `/${alias}` === token))
    )
  )
}

export function leadingNativeChatPickerToken(draft: string): string | null {
  return nativeChatCommandTokenPosition(draft)?.token ?? /^\s*(\$\S+)/.exec(draft)?.[1] ?? null
}

// Names already counted, by draft, so sending the same draft does not count them again.
const countedTokens = new Map<string, string>()
// The last counted name each draft handed to a send, until the user starts another text there.
const sentTokens = new Map<string, { token: string }>()
const MAX_COUNTED_TOKENS = 200

function setCountedToken(draftScope: string, token: string): void {
  setBounded(countedTokens, draftScope, token)
}

function setBounded<T>(byDraft: Map<string, T>, draftScope: string, value: T): void {
  byDraft.delete(draftScope)
  byDraft.set(draftScope, value)
  if (byDraft.size > MAX_COUNTED_TOKENS) {
    const [oldest] = byDraft.keys()
    byDraft.delete(oldest!)
  }
}

/** For a name counted when it was picked, or a draft whose earlier send already counted it. */
export function rememberCountedNativeChatToken(draftScope: string, draft: string): void {
  const token = leadingNativeChatPickerToken(draft)
  if (token) {
    setCountedToken(draftScope, token)
  }
}

/** A draft before and after text was returned into it. */
type ReturnedInto = { before: string; after: string }

// A draft that already started with the same name keeps its own use, unless the text replaced it.
function returnedTextLeads(token: string, { before, after }: ReturnedInto): boolean {
  const kept = before.trimEnd()
  return (
    leadingNativeChatPickerToken(after) === token &&
    (leadingNativeChatPickerToken(before) !== token ||
      (after.trimEnd() !== kept && !after.startsWith(`${kept}\n`)))
  )
}

/** For sent text handed back into a draft: its use was counted, unless the draft starts with something else. */
export function rememberReturnedNativeChatToken(
  draftScope: string,
  sent: string,
  draft: ReturnedInto
): void {
  const token = leadingNativeChatPickerToken(sent)
  if (token && returnedTextLeads(token, draft)) {
    setCountedToken(draftScope, token)
  }
}

/** Follows text moved into another draft, unless that draft starts with something else. */
export function moveCountedNativeChatToken(from: string, to: string, draft: ReturnedInto): void {
  const token = countedTokens.get(from)
  countedTokens.delete(from)
  if (token && returnedTextLeads(token, draft)) {
    setCountedToken(to, token)
  }
}

/** Forgets the name once the user edits it. An emptied draft keeps it: a send that fails later returns the text. */
export function forgetEditedNativeChatToken(draftScope: string, draft: string): void {
  if (draft.trim() === '') {
    return
  }
  const token = leadingNativeChatPickerToken(draft)
  if (countedTokens.get(draftScope) !== token) {
    countedTokens.delete(draftScope)
  }
  if (sentTokens.get(draftScope)?.token !== token) {
    sentTokens.delete(draftScope)
  }
}

/** Hands a counted name to the send that carries it. Returns how to put it back if that send is refused. */
export function takeCountedNativeChatToken(draftScope: string, token: string): (() => void) | null {
  if (countedTokens.get(draftScope) !== token) {
    return null
  }
  countedTokens.delete(draftScope)
  const sent = { token }
  setBounded(sentTokens, draftScope, sent)
  return () => {
    if (sentTokens.get(draftScope) === sent && !countedTokens.has(draftScope)) {
      setCountedToken(draftScope, token)
    }
  }
}
