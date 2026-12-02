import { realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import {
  getAgentHookConfigPaths,
  type AgentHookTarget
} from '../../shared/agent-hook-listener/configuration/agent-hook-types'
import { isDefinitiveAbsence } from '../../shared/errors/definitive-filesystem-absence'
import {
  NON_CODEX_MANAGED_HOOK_REMOVERS,
  NON_CODEX_MANAGED_HOOK_STATUS_READERS,
  type ManagedAgentHookRemover
} from '../../main/agent-hooks/installation/non-codex-managed-hook-removers'
import { claudeHookService } from '../../main/claude/hook-service'
import { openClaudeHookService } from '../../main/openclaude/hook-service'
import { kiroHookService } from '../../main/kiro/hook-service'
import { hermesHookService } from '../../main/hermes/hook-service'
import { getDshManagedHooksPath } from '../../main/dsh/hook-settings'
import { getMuseManagedHooksPath } from '../../main/muse/hook-settings'
import { withOrcaHookPathOwnership } from '../../main/agent-hooks/installation/commands/managed-hook-command-ownership'

function isInsideGuestHome(path: string, logicalHome: string, realHome: string): boolean {
  const suffix = relative(logicalHome, path)
  if (!suffix || suffix === '..' || suffix.startsWith(`..${sep}`) || isAbsolute(suffix)) {
    return false
  }
  // A missing candidate still needs an owned parent; a link may redirect it before it exists.
  for (let candidate = resolve(path); ; candidate = dirname(candidate)) {
    try {
      return realpathSync(candidate) === resolve(realHome, relative(logicalHome, candidate))
    } catch (error) {
      if (!isDefinitiveAbsence(error)) {
        throw error
      }
      if (candidate === logicalHome) {
        return false
      }
    }
  }
}

/** Use the guest's POSIX removers, including their provider-specific ownership checks. */
export async function removeWslGuestAgentHooks(
  agents: readonly AgentHookTarget[]
): Promise<AgentHookTarget[]> {
  const home = resolve(homedir())
  const realHome = realpathSync(home)
  const canModify = (path: string): boolean => isInsideGuestHome(path, home, realHome)
  const scopedRemovers = new Map<AgentHookTarget, ManagedAgentHookRemover[1]>([
    ['claude', () => claudeHookService.removeGuestHooks(home, canModify)],
    ['openclaude', () => openClaudeHookService.removeGuestHooks(home, canModify)],
    ['hermes', () => hermesHookService.removeGuestHooks(canModify)]
  ])
  const readers = new Map(NON_CODEX_MANAGED_HOOK_STATUS_READERS)
  const failed: AgentHookTarget[] = []
  for (const [agent, remove] of NON_CODEX_MANAGED_HOOK_REMOVERS) {
    if (!agents.includes(agent)) {
      continue
    }
    try {
      const scoped = scopedRemovers.get(agent)
      if (scoped) {
        const status = await withOrcaHookPathOwnership(scoped)
        if (status.state === 'error' || status.managedHooksPresent) {
          failed.push(agent)
        }
        continue
      }
      const before = readers.get(agent)?.()
      if (before?.state === 'error') {
        failed.push(agent)
        continue
      }
      if (!before || (!before.managedHooksPresent && agent !== 'dsh' && agent !== 'muse')) {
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
      const after = await withOrcaHookPathOwnership(() =>
        agent === 'kiro' ? kiroHookService.remove(canModify) : remove()
      )
      if (after.state === 'error' || after.managedHooksPresent) {
        failed.push(agent)
      }
    } catch {
      failed.push(agent)
    }
  }
  return failed
}
