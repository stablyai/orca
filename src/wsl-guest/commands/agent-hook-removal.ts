import { realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, relative, sep } from 'node:path'
import {
  getAgentHookConfigPaths,
  type AgentHookTarget
} from '../../shared/agent-hook-listener/configuration/agent-hook-types'
import { isDefinitiveAbsence } from '../../shared/errors/definitive-filesystem-absence'
import {
  MANAGED_AGENT_HOOK_REMOVERS,
  MANAGED_AGENT_HOOK_STATUS_READERS,
  type ManagedAgentHookRemover
} from '../../main/agent-hooks/installation/managed-agent-hook-registry'
import { claudeHookService } from '../../main/claude/hook-service'
import { openClaudeHookService } from '../../main/openclaude/hook-service'
import { kiroHookService } from '../../main/kiro/hook-service'
import { hermesHookService } from '../../main/hermes/hook-service'
import { getDshManagedHooksPath } from '../../main/dsh/hook-settings'
import { getMuseManagedHooksPath } from '../../main/muse/hook-settings'

function isInsideGuestHome(path: string, home: string): boolean {
  try {
    const suffix = relative(home, realpathSync(path))
    return suffix !== '' && suffix !== '..' && !suffix.startsWith(`..${sep}`) && !isAbsolute(suffix)
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return true
    }
    throw error
  }
}

/** Use the guest's POSIX removers, including their provider-specific ownership checks. */
export async function removeWslGuestAgentHooks(
  agents: readonly AgentHookTarget[]
): Promise<AgentHookTarget[]> {
  const home = realpathSync(homedir())
  const canModify = (path: string): boolean => isInsideGuestHome(path, home)
  const scopedRemovers = new Map<AgentHookTarget, ManagedAgentHookRemover[1]>([
    ['claude', () => claudeHookService.removeGuestHooks(home)],
    ['openclaude', () => openClaudeHookService.removeGuestHooks(home)],
    ['kiro', () => kiroHookService.remove(canModify)],
    ['hermes', () => hermesHookService.remove(canModify)]
  ])
  const readers = new Map(MANAGED_AGENT_HOOK_STATUS_READERS)
  const failed: AgentHookTarget[] = []
  for (const [agent, remove] of MANAGED_AGENT_HOOK_REMOVERS) {
    // Codex's runtime writer and its trust queue are on the Windows host.
    if (agent === 'codex' || !agents.includes(agent)) {
      continue
    }
    try {
      const before = readers.get(agent)?.()
      if (before?.state === 'error') {
        failed.push(agent)
        continue
      }
      if (!before?.managedHooksPresent) {
        continue
      }
      const paths = getAgentHookConfigPaths(before)
      if (agent === 'dsh') {
        paths.push(getDshManagedHooksPath())
      } else if (agent === 'muse') {
        paths.push(getMuseManagedHooksPath())
      }
      if (!paths.length || !paths.every(canModify)) {
        failed.push(agent)
        continue
      }
      const after = await (scopedRemovers.get(agent) ?? remove)()
      if (after.state === 'error' || after.managedHooksPresent) {
        failed.push(agent)
      }
    } catch {
      failed.push(agent)
    }
  }
  return failed
}
