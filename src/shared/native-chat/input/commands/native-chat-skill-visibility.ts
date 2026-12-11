import type { AgentType } from '../../../agent-status/contracts/agent-status-types'
import type { AgentSessionSlashCommand } from '../../../agent-session/agent-session-wire'
import type { DiscoveredSkill, SkillDiscoveryResult } from '../../../skills/discovery/skills'
import {
  getNativeChatAgentProfile,
  getVerifiedNativeChatCommands,
  readsSkillSource
} from './native-chat-agent-profiles'
import {
  sessionReportedSkills,
  type NativeChatSessionSkill,
  type SlashCommandSuggestion
} from './native-chat-slash-commands'
import { isStructuredAgentSessionComposerCommand } from '../../../agent-session/view/structured-agent-session-composer'

function normalizedDescription(description: string | null | undefined): string {
  return description?.replace(/\s+/g, ' ').trim() ?? ''
}

/** Only unclassify namesake commands a scanned skill can replace. Never override host-owned dispatch (/compact). */
export function classifyPickerCommands(
  commands: readonly SlashCommandSuggestion[],
  skills: readonly DiscoveredSkill[],
  options: {
    reportMayListSkills: boolean
    reportMayListSkillsByName?: boolean
    isSendCommand: (name: string) => boolean
    isKnownNativeCommand?: (name: string) => boolean
  }
): readonly SlashCommandSuggestion[] {
  const skillDescriptions = options.reportMayListSkills
    ? new Set(skills.map((skill) => `${skill.name}\0${normalizedDescription(skill.description)}`))
    : null
  const skillNames = options.reportMayListSkillsByName
    ? new Set(skills.map((skill) => skill.name))
    : null
  return commands.map((command) => {
    const matchesSkillByName =
      skillNames?.has(command.name) === true &&
      !command.orcaOwned &&
      !command.builtin &&
      options.isKnownNativeCommand?.(command.name) !== true
    const unclassified =
      (command.kindUnspecified === true ||
        skillDescriptions?.has(`${command.name}\0${normalizedDescription(command.description)}`) ===
          true ||
        matchesSkillByName) &&
      !options.isSendCommand(command.name)
    if (unclassified === (command.kindUnspecified === true)) {
      return command
    }
    const { kindUnspecified: _dropped, ...classified } = command
    return unclassified ? { ...command, kindUnspecified: true } : classified
  })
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
  reported: readonly AgentSessionSlashCommand[] | undefined
): readonly NativeChatSessionSkill[] | undefined {
  const keepsScannedSkills = getNativeChatAgentProfile(agent)?.keepsScannedSkills === true
  return reported !== undefined && !keepsScannedSkills
    ? sessionReportedSkills(reported, agent)
    : undefined
}

export function nativeChatPickerCommands(
  agent: AgentType,
  commands: readonly SlashCommandSuggestion[],
  scannedSkills: readonly DiscoveredSkill[]
): readonly SlashCommandSuggestion[] {
  const profile = getNativeChatAgentProfile(agent)
  const knownNativeNames = new Set(
    getVerifiedNativeChatCommands(agent).map((command) => command.name)
  )
  return classifyPickerCommands(commands, scannedSkills, {
    // A chat that keeps scanned skills (OpenCode) may report each as a command too.
    reportMayListSkills: profile?.keepsScannedSkills === true,
    reportMayListSkillsByName: profile?.reportMayListSkillsByName === true,
    isKnownNativeCommand: (name) => knownNativeNames.has(name),
    isSendCommand: (name) => isStructuredAgentSessionComposerCommand(`/${name}`, agent, [])
  })
}
