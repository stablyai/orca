import { afterEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { DIAGNOSTICS_HANDLERS } from '../../../../src/cli/diagnostics/diagnostics'
import type { FolderWorkspace } from '../../../../src/shared/folder-workspaces/folder-workspace-types'
import type { SessionInfo } from '../../../../src/main/daemon/protocol/daemon-session-info'
import type { RpcContext } from '../../../../src/main/runtime/rpc/core'
import { DIAGNOSTICS_METHODS } from '../../../../src/main/runtime/rpc/methods/host-management/diagnostics'
import { collectMemorySnapshot } from '../../../../src/main/memory/collector'
import {
  hydrateLocalPtyRegistryAtBoot,
  LOCAL_PTY_REGISTRY_BOOT_HYDRATION_DEADLINE_MS
} from '../../../../src/main/memory/hydrate-local-pty-registry'
import { getRegisteredPtyPid, unregisterPty } from '../../../../src/main/memory/pty-registry'

const inventory = vi.hoisted(() => {
  const listConnectedSessions = vi.fn<() => Promise<SessionInfo[]>>()
  return {
    provider: {},
    listSessions: vi.fn<() => Promise<SessionInfo[]>>(),
    listConnectedSessions,
    observeConnectedSessions: () => ({
      sessions: listConnectedSessions(),
      isActive: () => true,
      isCurrent: () => true,
      dispose: () => {}
    })
  }
})
vi.mock('../../../../src/main/daemon/providers/lifecycle/daemon-provider-state', () => ({
  getDaemonProvider: () => inventory.provider
}))
vi.mock('../../../../src/main/daemon/providers/lifecycle/daemon-provider-routing', () => ({
  getAllDaemonAdapters: () => [inventory]
}))

const workspaceId = 'folder:sample'
const retainedId = `${workspaceId}@@retained`
const missingPidId = `${workspaceId}@@unknown-pid`
const unknownWorkspaceId = 'folder:unknown@@retained'
const folder: FolderWorkspace = {
  id: 'sample',
  executionHostId: 'local',
  projectGroupId: 'fixture-project',
  name: 'Fixture Workspace',
  folderPath: '/tmp',
  linkedTask: null,
  comment: '',
  isArchived: false,
  isUnread: false,
  isPinned: false,
  sortOrder: 0,
  lastActivityAt: 0,
  createdAt: 0,
  updatedAt: 0
}
const store = {
  getRepos: () => [],
  getFolderWorkspaces: () => [folder],
  getFolderWorkspace: (id: string) => (id === folder.id ? folder : undefined),
  getProjectGroups: () => [],
  getAllWorktreeMeta: () => ({}),
  getAllWorktreeMetaForHost: () => ({}),
  getRepo: () => undefined,
  getWorktreeMeta: () => undefined
}
const cliSnapshot = z.object({
  result: z.object({
    terminalRegistryIncomplete: z.literal(true).optional(),
    unattributedTerminalCount: z.number(),
    worktrees: z.array(
      z.object({ sessions: z.array(z.object({ sessionId: z.string(), pid: z.number() })) })
    )
  })
})

function session(sessionId: string, pid: number | null = null): SessionInfo {
  return {
    sessionId,
    pid,
    cwd: '/tmp',
    state: 'running',
    shellState: 'ready',
    isAlive: true,
    rows: 24,
    cols: 80,
    createdAt: 1
  }
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  for (const id of [retainedId, missingPidId, unknownWorkspaceId]) {
    unregisterPty(id)
  }
})

it('reports incomplete CLI diagnostics before and after a boot timeout, then accounts for the retained local PTY', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const output = vi.spyOn(console, 'log').mockImplementation(() => {})
  const collect = () => collectMemorySnapshot(store)
  const seam = { runtime: { getMemorySnapshot: collect }, caller: { kind: 'local-cli' as const } }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this RPC only reads the snapshot accessor and the transport-stamped caller.
  const ctx = seam as unknown as RpcContext
  const method = DIAGNOSTICS_METHODS[0]
  const defaultParams = method.params.parse(undefined)
  const call = async () => ({
    ok: true as const,
    id: 'sample',
    _meta: { runtimeId: 'sample' },
    result: await method.handler(defaultParams, ctx)
  })
  const cli = DIAGNOSTICS_HANDLERS['diagnostics memory']
  const invoke = (json: boolean) => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the real CLI handler reads only call() and json.
    return cli({ client: { call }, json } as unknown as Parameters<typeof cli>[0])
  }

  // The desktop can serve diagnostics before the provider's startup hook begins hydration.
  await invoke(true)
  const beforeBoot = cliSnapshot.parse(JSON.parse(output.mock.lastCall?.[0] ?? ''))
  expect(beforeBoot.result.terminalRegistryIncomplete).toBe(true)
  expect(inventory.listSessions).not.toHaveBeenCalled()
  expect(inventory.listConnectedSessions).not.toHaveBeenCalled()

  let finishBoot!: (sessions: SessionInfo[]) => void
  inventory.listSessions.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finishBoot = resolve
      })
  )
  const boot = hydrateLocalPtyRegistryAtBoot(store)
  await vi.advanceTimersByTimeAsync(LOCAL_PTY_REGISTRY_BOOT_HYDRATION_DEADLINE_MS)
  await boot
  finishBoot([])

  let finishRecovery!: (sessions: SessionInfo[]) => void
  inventory.listConnectedSessions.mockImplementation(
    () =>
      new Promise((resolve) => {
        finishRecovery = resolve
      })
  )
  const pairedContext: RpcContext = {
    ...ctx,
    caller: { kind: 'paired-device', deviceId: 'fixture-phone' }
  }
  const paired = await method.handler(defaultParams, pairedContext)
  expect(paired).not.toHaveProperty('terminalRegistryIncomplete')
  expect(paired).not.toHaveProperty('agentProcesses')
  const optedIn = await method.handler(method.params.parse({ includeAgents: true }), pairedContext)
  expect(optedIn).toHaveProperty('agentProcesses')
  expect(optedIn).not.toHaveProperty('terminalRegistryIncomplete')
  expect(inventory.listConnectedSessions).not.toHaveBeenCalled()

  inventory.listConnectedSessions.mockRejectedValueOnce(new Error('already disconnected'))
  await invoke(true)
  const before = cliSnapshot.parse(JSON.parse(output.mock.lastCall?.[0] ?? ''))
  expect(before.result.worktrees.flatMap((row) => row.sessions)).not.toContainEqual(
    expect.objectContaining({ sessionId: retainedId })
  )
  expect(before.result).toMatchObject({
    terminalRegistryIncomplete: true,
    unattributedTerminalCount: 0
  })

  await invoke(false)
  expect(output.mock.lastCall?.[0]).toContain('terminalRegistry: incomplete')
  expect(inventory.listSessions).toHaveBeenCalledTimes(1)
  expect(inventory.listConnectedSessions).toHaveBeenCalledTimes(1)

  await vi.advanceTimersByTimeAsync(30_000)
  await invoke(true)
  await invoke(false)
  expect(inventory.listConnectedSessions).toHaveBeenCalledTimes(2)

  const stableRows = [
    session(retainedId, process.pid),
    session(missingPidId),
    session(unknownWorkspaceId, process.pid)
  ]
  inventory.listConnectedSessions.mockResolvedValueOnce(stableRows)
  finishRecovery(stableRows)
  await vi.advanceTimersByTimeAsync(0)
  await invoke(true)
  const recovered = cliSnapshot.parse(JSON.parse(output.mock.lastCall?.[0] ?? ''))
  expect(recovered.result).not.toHaveProperty('terminalRegistryIncomplete')
  expect(recovered.result.unattributedTerminalCount).toBe(1)
  expect(recovered.result.worktrees.flatMap((row) => row.sessions)).toContainEqual(
    expect.objectContaining({ sessionId: retainedId, pid: process.pid })
  )
  await invoke(false)
  expect(output.mock.lastCall?.[0]).toContain('unattributedTerminals: 1 (PID unknown)')
  expect(output.mock.lastCall?.[0]).not.toContain('terminalRegistry: incomplete')

  expect(getRegisteredPtyPid(unknownWorkspaceId)).toBeNull()
})
