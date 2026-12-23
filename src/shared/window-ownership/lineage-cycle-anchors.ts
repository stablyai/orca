import { parseRoutableExecutionHostId } from '../execution-host/execution-host'
import type { Worktree } from '../worktree/types'
import { workspaceIdentityOf, type WorkspaceIdentity } from './window-claims'

export function rowWorkspaceIdentity(
  row: Pick<Worktree, 'id' | 'hostId'>
): WorkspaceIdentity | null {
  const host = parseRoutableExecutionHostId(row.hostId)
  return host ? workspaceIdentityOf(host.id, row.id) : null
}

/** Assign the nearest claimed bot home along a cyclic lineage component. */
export function assignCycleBotHomes<Row extends Worktree>(
  path: readonly [string, Row][],
  cycleStart: number,
  claimedBotHomes: ReadonlySet<WorkspaceIdentity>,
  botHomeByKey: Map<string, WorkspaceIdentity | null>
): WorkspaceIdentity | null {
  const cycleLen = path.length - cycleStart
  let claimedOffset = -1
  for (let offset = cycleLen - 1; offset >= 0; offset -= 1) {
    const wsId = rowWorkspaceIdentity(path[cycleStart + offset][1])
    if (wsId !== null && claimedBotHomes.has(wsId)) {
      claimedOffset = offset
      break
    }
  }
  if (claimedOffset === -1) {
    for (let index = cycleStart; index < path.length; index += 1) {
      botHomeByKey.set(path[index][0], null)
    }
    return null
  }
  let currentBotHome: WorkspaceIdentity | null = rowWorkspaceIdentity(
    path[cycleStart + claimedOffset][1]
  )
  for (let step = 0; step < cycleLen; step += 1) {
    const offset = (claimedOffset - step + cycleLen) % cycleLen
    const [nodeIdentity, nodeRow] = path[cycleStart + offset]
    const wsId = rowWorkspaceIdentity(nodeRow)
    if (wsId !== null && claimedBotHomes.has(wsId)) {
      currentBotHome = wsId
    }
    botHomeByKey.set(nodeIdentity, currentBotHome)
  }
  return botHomeByKey.get(path[cycleStart][0]) ?? null
}

/** Assign each cyclic node's nearest strict enclosing claimed ancestor (excluding itself). */
export function assignCycleEnclosingAnchors<Row extends Worktree>(
  path: readonly [string, Row][],
  cycleStart: number,
  claimedAnchors: ReadonlySet<WorkspaceIdentity>,
  enclosingAnchorByKey: Map<string, WorkspaceIdentity | null>
): WorkspaceIdentity | null {
  let currentAnchor: WorkspaceIdentity | null = null
  for (let pass = 0; pass < 2; pass += 1) {
    for (let index = path.length - 1; index >= cycleStart; index -= 1) {
      const [nodeIdentity, nodeRow] = path[index]
      const wsId = rowWorkspaceIdentity(nodeRow)
      enclosingAnchorByKey.set(
        nodeIdentity,
        currentAnchor !== null && currentAnchor !== wsId ? currentAnchor : null
      )
      if (wsId !== null && claimedAnchors.has(wsId)) {
        currentAnchor = wsId
      }
    }
  }
  const entryWsId = rowWorkspaceIdentity(path[cycleStart][1])
  if (entryWsId !== null && claimedAnchors.has(entryWsId)) {
    return entryWsId
  }
  return enclosingAnchorByKey.get(path[cycleStart][0]) ?? null
}
