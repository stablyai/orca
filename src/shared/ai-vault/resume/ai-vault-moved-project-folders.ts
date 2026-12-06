import { rebaseCwdFromPriorWorkspaceRoot } from '../../agent-launch/startup/moved-workspace-cwd'
import { LOCAL_EXECUTION_HOST_ID } from '../../execution-host/execution-host'
import type { AiVaultAgent, AiVaultSession } from '../contracts/ai-vault-types'

/** A folder project's location, with the ids of the earlier locations that no longer exist. */
export type AiVaultMovedProjectFolder = { path: string; priorWorktreeIds: string[] }

// These key saved conversations by folder, so a new folder can open an empty one.
const KEYED_BY_RECORDED_CWD: ReadonlySet<AiVaultAgent> = new Set(['kimi', 'muse', 'dsh'])

export function movedAiVaultSessionCwd(
  session: Partial<Pick<AiVaultSession, 'agent' | 'cwd' | 'executionHostId'>>,
  folders: readonly AiVaultMovedProjectFolder[] | undefined
): string | null {
  const { agent, cwd, executionHostId = LOCAL_EXECUTION_HOST_ID } = session
  if (!cwd || executionHostId !== LOCAL_EXECUTION_HOST_ID) {
    return null
  }
  if (agent && KEYED_BY_RECORDED_CWD.has(agent)) {
    return null
  }
  const moved = new Set(
    (folders ?? []).flatMap(
      (folder) => rebaseCwdFromPriorWorkspaceRoot(cwd, folder.path, folder.priorWorktreeIds) ?? []
    )
  )
  return moved.size === 1 ? [...moved][0] : null
}
