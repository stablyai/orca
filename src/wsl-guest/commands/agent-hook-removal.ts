import { realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, relative, sep } from 'node:path'
import { getAgentHookConfigPaths, type AgentHookTarget } from '../../shared/agent-hook-listener/configuration/agent-hook-types'
import { isDefinitiveAbsence } from '../../shared/errors/definitive-filesystem-absence'
import { MANAGED_AGENT_HOOK_REMOVERS, MANAGED_AGENT_HOOK_STATUS_READERS } from '../../main/agent-hooks/installation/managed-agent-hook-registry'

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
  const readers = new Map(MANAGED_AGENT_HOOK_STATUS_READERS)
  const failed: AgentHookTarget[] = []
  for (const [agent, remove] of MANAGED_AGENT_HOOK_REMOVERS) {
    // Codex's runtime writer and its trust queue are on the Windows host.
    if (agent === 'codex' || !agents.includes(agent)) {
      continue
    }
    try {
      const before = readers.get(agent)?.()
      if (!before?.managedHooksPresent) {
        continue
      }
      const paths = getAgentHookConfigPaths(before)
      if (!paths.length || !paths.every((path) => isInsideGuestHome(path, home))) {
        failed.push(agent)
        continue
      }
      const after = await remove()
      if (after.state === 'error' || after.managedHooksPresent) {
        failed.push(agent)
      }
    } catch {
      failed.push(agent)
    }
  }
  return failed
}
