import type { AgentType } from '../../../agent-status/contracts/agent-status-types'
import type { AgentSessionSlashCommand } from '../../../agent-session/agent-session-wire'
import type { DiscoveredSkill, SkillDiscoveryResult } from '../../../skills/discovery/skills'
import {
  getNativeChatAgentProfile,
  readsSkillSource,
  type NativeChatAgentProfile
} from './native-chat-agent-profiles'
import { isTokenSafe, skillDirectoryName } from '../composer/native-chat-reported-skill'
import { classifyPickerCommands } from '../composer/native-chat-picker-items'
import {
  sessionReportedSkills,
  type NativeChatSessionSkill,
  type SlashCommandSuggestion
} from './native-chat-slash-commands'
import type { NativeChatInvocations } from './native-chat-invocation-tokens'
import { isStructuredAgentSessionComposerCommand } from '../../../agent-session/view/structured-agent-session-composer'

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
  return rootPaths.some((rootPath) => readsRoot(profile, rootPath, skill, result))
}

function readsRoot(
  profile: NativeChatAgentProfile,
  rootPath: string,
  skill: DiscoveredSkill,
  result: Pick<SkillDiscoveryResult, 'sources'>
): boolean {
  return result.sources.some(
    (entry) => entry.path === rootPath && readsSkillSource(profile, entry, skill)
  )
}

/** The skills this native-chat agent reads, each with the name the agent invokes it by. */
export function nativeChatSkillsForAgent(
  agent: AgentType,
  result: Pick<SkillDiscoveryResult, 'skills' | 'sources'>
): DiscoveredSkill[] {
  const profile = getNativeChatAgentProfile(agent)
  const visible = result.skills.filter((skill) => isNativeChatSkillForAgent(agent, skill, result))
  if (!profile) {
    return visible
  }
  return visible.flatMap((skill) => {
    // Plugin skills already go by their folder.
    const usesFolder = !skill.pluginName && (skill.unnamed === true || !isTokenSafe(skill.name))
    if (!profile.skillIdFromDirectory && !usesFolder) {
      return skill
    }
    const ids = (skill.skillFolders ?? [])
      .filter(
        ({ rootPath, name }) =>
          isTokenSafe(`${profile.skillNamePrefix ?? ''}${name}`) &&
          readsRoot(profile, rootPath, skill, result)
      )
      .map(({ name }) => name)
    if (usesFolder && ids.length === 0) {
      // No folder this agent reads has a name that can be typed.
      if (skill.skillFolders?.length) {
        return []
      }
      ids.push(skillDirectoryName(skill))
    }
    // Keep the name when it is a real ID too, or when an older host sent no folders.
    return ids.length === 0 || ids.includes(skill.name)
      ? skill
      : { ...skill, invocationName: ids[0] }
  })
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

/** What a sent message's tokens are checked against, from the skills the chat reported. */
export function nativeChatInvocations(
  agent: AgentType | null | undefined,
  reported: readonly AgentSessionSlashCommand[] | undefined
): NativeChatInvocations {
  const skillPrefix = getNativeChatAgentProfile(agent)?.skillPrefix ?? '/'
  const skills = sessionReportedSkills(reported ?? [], agent ?? undefined)
  return { skillPrefix, skillTokens: new Set(skills.map(({ name }) => `${skillPrefix}${name}`)) }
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
