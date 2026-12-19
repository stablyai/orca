import { QWEN_CODE_WITHHELD_COMMANDS } from '../../../agent-session/requests/acp-command-text'
import type { AgentType } from '../../../agent-status/contracts/agent-status-types'
import type { AgentSessionSlashCommand } from '../../../agent-session/agent-session-wire'
import type { DiscoveredSkill, SkillDiscoveryResult } from '../../../skills/discovery/skills'
import {
  getNativeChatAgentProfile,
  readsSkillSource,
  type NativeChatAgentProfile
} from './native-chat-agent-profiles'
import { classifyPickerCommands } from '../composer/native-chat-picker-items'
import {
  sessionReportedSkills,
  type NativeChatSessionSkill,
  type SlashCommandSuggestion
} from './native-chat-slash-commands'
import { isStructuredAgentSessionComposerCommand } from '../../../agent-session/view/structured-agent-session-composer'

export type NativeChatPickerProfile = NativeChatAgentProfile & { fileReferencesOnly?: true }

/** Item comments send picked files by path, so their tokens never reach a chat command parser. */
export function getPickerProfile(
  agent: AgentType,
  skillsOnly = false
): NativeChatPickerProfile | null {
  const profile = getNativeChatAgentProfile(agent)
  return profile && skillsOnly ? { ...profile, fileReferencesOnly: true } : profile
}

export function usesQwenSlashCommands(profile: NativeChatPickerProfile): boolean {
  return profile.skillSourceOwner === 'qwen-code' && !profile.fileReferencesOnly
}

// Qwen expands a skill only when its slash token starts the prompt.
export function supportsMidPromptSlash(
  profile: NativeChatPickerProfile | null,
  sessionSkills?: readonly NativeChatSessionSkill[]
): boolean {
  return profile ? !usesQwenSlashCommands(profile) : Boolean(sessionSkills?.length)
}

export function isNativeChatSkillForAgent(
  agent: AgentType,
  skill: DiscoveredSkill,
  result?: Pick<SkillDiscoveryResult, 'sources'>
): boolean {
  const profile = getNativeChatAgentProfile(agent)
  if (!profile) {
    return false
  }
  if (!result) {
    return (
      agent === 'codex' &&
      (skill.providers.includes('codex') || skill.providers.includes('agent-skills'))
    )
  }
  // Canonical dedup may hide alternate symlink roots, and two sources can share a path (a project
  // in the home folder); any one that grants visibility counts, regardless of scan order.
  const rootPaths = skill.rootPaths?.length ? skill.rootPaths : [skill.rootPath]
  return rootPaths.some((rootPath) =>
    result.sources.some(
      (entry) => entry.path === rootPath && readsSkillSource(profile, entry, skill)
    )
  )
}

/** Skills the session reported; undefined keeps the host disk scan (also for chats that keep scanned skills). */
export function nativeChatSessionSkills(
  agent: AgentType,
  reported: readonly AgentSessionSlashCommand[] | undefined,
  commands: readonly SlashCommandSuggestion[] = []
): readonly NativeChatSessionSkill[] | undefined {
  const keepsScannedSkills = getNativeChatAgentProfile(agent)?.keepsScannedSkills === true
  if (reported === undefined || keepsScannedSkills) {
    return undefined
  }
  const skills = sessionReportedSkills(reported, agent)
  if (agent !== 'qwen-code') {
    return skills
  }
  const allowed = qwenPickerSkillFilter(commands)
  return skills.filter(({ name }) => allowed(name))
}

/** Only the Orca commands offered in this chat take precedence over Qwen skills. */
export function qwenPickerSkillFilter(
  commands: readonly SlashCommandSuggestion[]
): (name: string) => boolean {
  const owned = new Set(
    commands.filter((row) => row.orcaOwned).map((row) => row.name.toLowerCase())
  )
  return (name) => {
    const key = name.toLowerCase()
    return (
      !owned.has(key) &&
      !QWEN_CODE_WITHHELD_COMMANDS.includes(key) &&
      !isStructuredAgentSessionComposerCommand(`/${name}`, 'qwen-code', [])
    )
  }
}

export function nativeChatPickerCommands(
  agent: AgentType,
  commands: readonly SlashCommandSuggestion[],
  scannedSkills: readonly DiscoveredSkill[]
): readonly SlashCommandSuggestion[] {
  return classifyPickerCommands(commands, scannedSkills, {
    // A chat that keeps scanned skills (OpenCode) may report each as a command too.
    reportMayListSkills: getNativeChatAgentProfile(agent)?.keepsScannedSkills === true,
    isSendCommand: (name) => isStructuredAgentSessionComposerCommand(`/${name}`, agent, [])
  })
}
