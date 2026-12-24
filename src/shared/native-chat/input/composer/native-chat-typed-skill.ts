import type { NativeChatAgentProfile } from '../commands/native-chat-agent-profiles'
import type {
  NativeChatSessionSkill,
  SlashCommandSuggestion
} from '../commands/native-chat-slash-commands'
import { deriveComposerAutocomplete } from './native-chat-composer-autocomplete'
import type {
  NativeChatPickerItem,
  NativeChatSkillDiscoverySnapshot
} from './native-chat-picker-items'

/** Only a unique, available file can stand in for a pick. A typed command or alias wins. */
export function typedCodexSkill(
  draft: string,
  profile: NativeChatAgentProfile | null,
  commands: readonly SlashCommandSuggestion[],
  discovery: NativeChatSkillDiscoverySnapshot,
  sessionSkills: readonly NativeChatSessionSkill[] | undefined
): Extract<NativeChatPickerItem, { kind: 'skill' }> | undefined {
  if (!profile?.slashSkillPicker || !draft.startsWith('/')) {
    return
  }
  const token = draft.split(/\s/u, 1)[0]
  const name = token.slice(1)
  if (
    !name ||
    name.includes('/') ||
    commands.some((row) => row.name === name || row.aliases?.includes(name))
  ) {
    return
  }
  const menu = deriveComposerAutocomplete(
    token,
    token.length,
    commands,
    discovery.skills,
    profile,
    discovery,
    null,
    sessionSkills
  )
  if (menu.mode !== 'slash') {
    return
  }
  const matches = menu.items.filter((row) => row.kind === 'skill' && row.token === token)
  const match = matches[0]
  if (
    matches.length === 1 &&
    match.kind === 'skill' &&
    match.path &&
    !match.unavailableReason &&
    match.sources.length <= 1
  ) {
    return match
  }
  return undefined
}
