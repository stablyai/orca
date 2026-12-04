import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { dispatch } from '../../../src/cli/dispatch/dispatch'
import { RuntimeClient } from '../../../src/cli/runtime/client'
import { RuntimeClientError } from '../../../src/cli/runtime/connection/types'
import { removeTree } from '../../../src/shared/file-write/windows-transient-lock-removal'
import { hostWorktreeTarget } from '../../../src/shared/worktree/host-qualified-identity'
import { composeWorktreeId } from '../../../src/shared/worktree/id'
import { makePaneKey } from '../../../src/shared/workspace-layout/stable-pane-id'
import { WORKTREE_CHILD_WORKER_GUARD_RUNTIME_CAPABILITY } from '../../../src/shared/remote-runtime/protocol/worktree-runtime-capabilities'
import { FolderWorkspaceDelete } from '../../../src/shared/rpc-contract/workspaces/folder-workspace-params'
import {
  folderWorkspaceKey,
  worktreeWorkspaceKey
} from '../../../src/shared/workspace/identity/workspace-scope'
import {
  closeTestStores,
  createStore,
  makeRepo,
  testState
} from '../../../src/main/persistence/persistence-test-harness'
import { LocalPtyProvider } from '../../../src/main/providers/local-pty/local-pty-provider'
import { installRealWorkerThreadChildProcesses } from '../../../src/main/worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { loadWorktreeRemovalRecordsForStore } from '../../../src/main/workspaces/removal/worktree-removal-records-load'
import { closeWorktreeRemovalRecords } from '../../../src/main/workspaces/removal/worktree-removal-table'
import { OrcaRuntimeService } from '../../../src/main/runtime/orca-runtime'
import { OrchestrationDb } from '../../../src/main/runtime/orchestration/db/orchestration-db'
import { RpcDispatcher } from '../../../src/main/runtime/rpc/dispatcher'
import { WORKTREE_METHODS } from '../../../src/main/runtime/rpc/methods/workspaces/worktree'
import { FOLDER_WORKSPACE_METHODS } from '../../../src/main/runtime/rpc/methods/workspaces/folder-workspace'
import { dispatchTaskToWorker } from '../../../src/main/runtime/orchestration/coordinator/dispatch/coordinator-task-dispatch'
import { admitTestWorker } from '../../../src/main/runtime/rpc/methods/orchestration/worker/start/workspace-worker-admission.test-fixture'
import { createWorkerWorktree } from '../../../src/main/runtime/rpc/methods/orchestration/worker/start/placement/worker-worktree-creation'
import {
  lifecycleWorkspaceKey,
  withRevalidatedWorkerScope
} from '../../../src/main/runtime/workspaces/lifecycle/workspace-worker-lifecycle'

installRealWorkerThreadChildProcesses()

afterEach(async () => {
  vi.restoreAllMocks()
  await closeWorktreeRemovalRecords()
  await closeTestStores()
  await removeTree(testState.dir)
})

async function initRemovalRepo() {
  testState.dir = await realpath(await mkdtemp(join(tmpdir(), 'orca-child-worker-rm-')))
  const repoPath = join(testState.dir, 'repo')
  await mkdir(repoPath)
  const git = (...args: string[]): void => {
    execFileSync('git', args, { cwd: repoPath, windowsHide: true })
  }
  git('init', '-q')
  git('-c', 'user.name=T', '-c', 'user.email=t@e.invalid', 'commit', '--allow-empty', '-qm', 'seed')
  const store = createStore()
  await loadWorktreeRemovalRecordsForStore(store)
  const repo = makeRepo({ id: 'repo', path: repoPath })
  store.addRepo(repo)
  const addWorktree = (
    name: string,
    parent?: { id: string; name: string },
    hostId: 'local' | 'ssh:fixture' = 'local'
  ) => {
    const path = join(testState.dir, name)
    git('worktree', 'add', '-qb', name, path)
    const id = composeWorktreeId(repo.id, path)
    const target = hostWorktreeTarget({ id, hostId })
    store.setWorktreeMeta(target, { instanceId: name })
    if (parent) {
      store.setWorktreeLineage(target, {
        worktreeId: id,
        worktreeInstanceId: name,
        parentWorktreeId: parent.id,
        parentWorktreeInstanceId: parent.name,
        origin: 'cli',
        capture: { source: 'explicit-cli-flag', confidence: 'explicit' },
        createdAt: 1
      })
    }
    return { id, path, name }
  }
  const linkFolder = (child: { id: string; name: string }, folderId: string) =>
    store.setFolderParentLineage(hostWorktreeTarget({ id: child.id, hostId: 'local' }), {
      childWorkspaceKey: worktreeWorkspaceKey(child.id),
      childInstanceId: child.name,
      parentWorkspaceKey: folderWorkspaceKey(folderId),
      parentInstanceId: folderId,
      origin: 'cli',
      capture: { source: 'explicit-cli-flag', confidence: 'explicit' },
      createdAt: 1
    })
  return { git, repo, repoPath, store, addWorktree, linkFolder }
}

function connectRemovalCli(
  runtime: OrcaRuntimeService,
  repoPath: string,
  isLegacyHost = () => false
) {
  const rpc = new RpcDispatcher({
    runtime,
    methods: [...WORKTREE_METHODS, ...FOLDER_WORKSPACE_METHODS]
  })
  const legacyRpc = new RpcDispatcher({
    runtime,
    methods: [
      ...WORKTREE_METHODS,
      ...FOLDER_WORKSPACE_METHODS.map((method) =>
        method.name === 'folderWorkspace.delete'
          ? {
              ...method,
              params: FolderWorkspaceDelete.omit({
                guardChildWorkers: true,
                reportDetachedChildren: true
              })
            }
          : method
      )
    ]
  })
  const client = new RuntimeClient(testState.dir, undefined, null, 'test-host', 'orca')
  vi.spyOn(client, 'call').mockImplementation(async (method, params, options) => {
    const status = runtime.getStatus()
    if (isLegacyHost()) {
      status.capabilities = status.capabilities?.filter(
        (capability) => capability !== WORKTREE_CHILD_WORKER_GUARD_RUNTIME_CAPABILITY
      )
    }
    if (method === 'status.get') {
      return {
        id: method,
        ok: true,
        result: status,
        _meta: { runtimeId: runtime.getRuntimeId() }
      }
    }
    const selection = options?.requestSelection
    const request = selection?.paramsForStatus(status) ?? params
    selection?.onDispatch?.()
    if (isLegacyHost() && method === 'folderWorkspace.delete') {
      expect(request).toMatchObject({ reportDetachedChildren: true })
    }
    const reply = await (isLegacyHost() ? legacyRpc : rpc).dispatch({
      id: method,
      authToken: 'test',
      method,
      params: request
    })
    if (!reply.ok) {
      throw new RuntimeClientError(reply.error.code, reply.error.message, reply.error.data)
    }
    return reply
  })
  return (id: string, force = false) =>
    dispatch(['worktree', 'rm'], {
      client,
      cwd: repoPath,
      flags: new Map<string, string | boolean>([
        ['worktree', `id:${id}`],
        ['force', force]
      ]),
      json: true
    })
}

it('forces removal of a worktree omitted from the Git catalog', async () => {
  const { git, store, addWorktree } = await initRemovalRepo()
  const stale = addWorktree('stale')
  await removeTree(stale.path)
  git('worktree', 'prune', '--expire=now')
  const runtime = new OrcaRuntimeService(store)
  const selector = `id:${stale.id}`
  await expect(runtime.showManagedWorktree(selector)).rejects.toThrow('selector_not_found')
  expect(store.getWorktreeMeta(stale.id)?.instanceId).toBe('stale')
  const rpc = new RpcDispatcher({ runtime, methods: WORKTREE_METHODS })
  await expect(
    rpc.dispatch({
      id: 'force-stale',
      authToken: 'test',
      method: 'worktree.rm',
      params: { worktree: selector, force: true, guardChildWorkers: true }
    })
  ).resolves.toMatchObject({ ok: true, result: { removed: true } })
  expect(store.getWorktreeMeta(stale.id)).toBeUndefined()
})

it('refuses a live child, reports explicit detachment, and accepts a settled child', async () => {
  const { repo, repoPath, store, addWorktree, linkFolder } = await initRemovalRepo()
  const parent = addWorktree('parent')
  const liveChild = addWorktree('live-child', parent)
  const settledParent = addWorktree('settled-parent')
  const settledChild = addWorktree('settled-child', settledParent)
  const group = store.createProjectGroup({ name: 'Folders', createdFrom: 'manual' })
  const folderPath = join(testState.dir, 'folder-parent')
  await mkdir(folderPath)
  store.addRepo(makeRepo({ id: 'folder-local', path: folderPath, projectGroupId: group.id }))
  store.addRepo(
    makeRepo({
      id: 'folder-ssh',
      path: folderPath,
      projectGroupId: group.id,
      connectionId: 'fixture'
    })
  )
  const folder = store.createFolderWorkspace({ projectGroupId: group.id, folderPath })
  const folderChild = addWorktree('folder-child')
  const folderKey = folderWorkspaceKey(folder.id)
  const folderChildKey = worktreeWorkspaceKey(folderChild.id)
  linkFolder(folderChild, folder.id)
  const db = new OrchestrationDb(':memory:')
  try {
    db.db
      .prepare(`INSERT INTO worker_dispatches (dispatch_id, state, worktree_id)
      VALUES ('live', 'ready', ?), ('settled', 'succeeded', ?), ('other-host', 'ready', ?), ('folder-worker', 'ready', ?)`)
      .run(liveChild.id, settledChild.id, settledChild.id, folderChild.id)
    const stamp = db.db.prepare(`INSERT INTO worker_terminal_resources
      (id, origin_dispatch_id, owner_dispatch_id, terminal_handle, host_scope)
      VALUES (?, ?, ?, ?, ?)`)
    stamp.run(
      'remote',
      'other-host',
      'other-host',
      'term_remote',
      '{"kind":"ssh","targetId":"other-host"}'
    )
    stamp.run('legacy', 'live', 'live', 'term_legacy', 'unrecognized-host')
    const runtime = makeTestRuntime(store, db)
    let legacyHost = false
    const remove = connectRemovalCli(runtime, repoPath, () => legacyHost)
    const output = vi.spyOn(console, 'log').mockImplementation(() => {})

    await expect(remove(parent.id)).rejects.toMatchObject({
      code: 'invalid_argument',
      message: expect.stringContaining(liveChild.id)
    })
    expect(existsSync(parent.path)).toBe(true)
    expect((await runtime.showManagedWorktree(`id:${liveChild.id}`)).parentWorktreeId).toBe(
      parent.id
    )

    legacyHost = true
    await expect(remove(parent.id)).rejects.toMatchObject({
      code: 'incompatible_runtime',
      message: expect.stringContaining('or use --force')
    })
    expect(existsSync(parent.path)).toBe(true)
    legacyHost = false

    const initial = await runtime.showManagedWorktree(`id:${parent.id}`)
    const parentKey = lifecycleWorkspaceKey(parent.id, 'local')
    const rpc = new RpcDispatcher({ runtime, methods: WORKTREE_METHODS })
    const { removal, lateChild } = await withRevalidatedWorkerScope(
      runtime,
      () => [parentKey],
      async () => {
        const removal = rpc.dispatch({
          id: 'force-after-snapshot',
          authToken: 'test',
          method: 'worktree.rm',
          params: {
            worktree: `id:${parent.id}`,
            hostId: 'local',
            force: true,
            guardChildWorkers: true
          }
        })
        await new Promise<void>((resolve) => setImmediate(resolve))
        const lateChild = addWorktree('late-child', parent)
        runtime.invalidateWorktreeScanCacheForRepo(repo.id)
        return { removal, lateChild }
      }
    )
    const forced = await removal
    expect(initial.childWorktreeIds).not.toContain(lateChild.id)
    expect(forced).toMatchObject({
      ok: true,
      result: {
        removed: true,
        detachedChildWorktreeIds: expect.arrayContaining([liveChild.id, lateChild.id])
      }
    })
    expect(existsSync(lateChild.path)).toBe(true)
    expect(existsSync(parent.path)).toBe(false)
    expect(existsSync(liveChild.path)).toBe(true)
    expect((await runtime.showManagedWorktree(`id:${liveChild.id}`)).parentWorktreeId).toBeNull()

    const sshParent = {
      ...(await runtime.showManagedWorktree(`id:${settledParent.id}`)),
      hostId: 'ssh:admitted' as const
    }
    const startingTask = db.createTask({ runId: 'run_legacy_local', spec: 'SSH worker start' })
    const starting = db.createStartingWorkerDispatch({
      taskId: startingTask.id,
      startOptions: { resolvedWorktreeId: settledChild.id },
      creator: { kind: 'system' },
      maxDepth: 1
    })
    const show = vi.spyOn(runtime, 'showManagedWorktree').mockResolvedValue(sshParent)
    const resolveTarget = vi.spyOn(runtime, 'resolveWorktreeRemovalTarget').mockResolvedValue({
      ...sshParent,
      registered: sshParent
    })
    await expect(remove(settledParent.id)).rejects.toMatchObject({
      code: 'invalid_argument',
      message: expect.stringContaining(settledChild.id)
    })
    show.mockRestore()
    resolveTarget.mockRestore()
    db.failWorkerStart(starting.dispatch.id, 'agent_readiness', 'Fixture finished the start')

    const injectedPane = makePaneKey('injected-tab', '22222222-2222-4222-8222-222222222222')
    vi.spyOn(runtime, 'getTerminalWorktreeIdForPaneKey').mockImplementation((pane) =>
      pane === injectedPane ? settledChild.id : null
    )
    const injectedTask = db.createTask({ runId: 'run_legacy_local', spec: 'Injected work' })
    const injected = db.createDispatchContext({
      taskId: injectedTask.id,
      assigneeHandle: 'term_injected',
      assigneePaneKey: injectedPane,
      processIncarnation: 'injected-process',
      creator: { kind: 'system' },
      maxDepth: 1
    })
    await expect(remove(settledParent.id)).rejects.toMatchObject({
      code: 'invalid_argument',
      message: expect.stringContaining(settledChild.id)
    })
    db.failDispatch(injected.id, 'Fixture finished the dispatch')
    vi.spyOn(runtime, 'getTerminalWorktreeIdForHandle').mockImplementation((handle) =>
      handle === 'term_injected' ? settledChild.id : composeWorktreeId(repo.id, repoPath)
    )
    vi.spyOn(runtime, 'sendTerminalAgentPrompt').mockResolvedValue({
      handle: 'term_unrelated',
      accepted: true,
      bytesWritten: 1
    })
    const assign = (targetHandle: string) => dispatchTestTask(runtime, db, targetHandle)
    const removeOnHost = runtime.removeManagedWorktree.bind(runtime)
    const blockDelete = vi
      .spyOn(runtime, 'removeManagedWorktree')
      .mockImplementationOnce(async (...args) => {
        await expect(assign('term_injected')).rejects.toThrow('This workspace is being removed')
        await expect(assign('term_unrelated')).resolves.toBe('dispatched')
        await expect(
          runtime.updateManagedWorktreeMeta(`id:${liveChild.id}`, {
            lineage: { parentWorktree: `id:${settledParent.id}` }
          })
        ).rejects.toThrow('This workspace is being removed')
        return removeOnHost(...args)
      })
    await remove(settledParent.id)
    blockDelete.mockRestore()
    expect(existsSync(settledParent.path)).toBe(false)
    expect(existsSync(settledChild.path)).toBe(true)

    expect(() => runtime.resolveManagedFolderWorkspace(folderKey)).toThrow('selector_ambiguous')
    await expect(remove(folderKey)).rejects.toMatchObject({
      code: 'invalid_argument',
      message: expect.stringContaining(folderChild.id)
    })
    expect(store.getWorkspaceLineage(folderChildKey)?.parentWorkspaceKey).toBe(folderKey)
    await remove(folderKey, true)
    expect(JSON.parse(output.mock.lastCall?.[0])).toMatchObject({
      result: { removed: true, detachedChildWorktreeIds: [folderChild.id] }
    })
    expect(existsSync(folderPath)).toBe(true)
    expect(store.getFolderWorkspace(folder.id)).toBeUndefined()
    expect(store.getWorkspaceLineage(folderChildKey)).toBeUndefined()

    const legacyFolder = store.createFolderWorkspace({ projectGroupId: group.id, folderPath })
    const legacyFolderKey = folderWorkspaceKey(legacyFolder.id)
    linkFolder(folderChild, legacyFolder.id)
    legacyHost = true
    await expect(remove(legacyFolderKey)).rejects.toMatchObject({ code: 'incompatible_runtime' })
    expect(store.getWorkspaceLineage(folderChildKey)?.parentWorkspaceKey).toBe(legacyFolderKey)
    await remove(legacyFolderKey, true)
    const legacyReceipt = JSON.parse(output.mock.lastCall?.[0]).result
    expect(legacyReceipt).toMatchObject({
      removed: true,
      warning: expect.stringContaining('did not report which children were detached')
    })
    expect(legacyReceipt.detachedChildWorktreeIds).toBeUndefined()
    expect(store.getWorkspaceLineage(folderChildKey)).toBeUndefined()
  } finally {
    db.close()
  }
})

it.each([
  { scope: 'only its recorded parent', recordsParent: true },
  { scope: 'every workspace on the host without a recorded parent', recordsParent: false }
])('an unplaced worker start blocks $scope', async ({ recordsParent }) => {
  const { repoPath, store, addWorktree } = await initRemovalRepo()
  const parent = addWorktree('parent')
  const other = addWorktree('other')
  const db = new OrchestrationDb(':memory:')
  try {
    const task = db.createTask({ runId: 'run_legacy_local', spec: 'Start a child worker' })
    db.createStartingWorkerDispatch({
      taskId: task.id,
      startOptions: {
        worktree: 'new-child',
        resolvedWorktreeId: null,
        ...(recordsParent ? { parentWorkspaceId: parent.id, parentHostId: 'local' } : {})
      },
      creator: { kind: 'system' },
      maxDepth: 1
    })
    const runtime = makeTestRuntime(store, db)
    const remove = connectRemovalCli(runtime, repoPath)
    const inProgress = { message: expect.stringContaining('A worker start is in progress') }
    await expect(remove(parent.id)).rejects.toMatchObject(inProgress)
    expect(existsSync(parent.path)).toBe(true)
    if (recordsParent) {
      await remove(other.id)
      expect(existsSync(other.path)).toBe(false)
    } else {
      await expect(remove(other.id)).rejects.toMatchObject(inProgress)
      expect(existsSync(other.path)).toBe(true)
    }
    await remove(parent.id, true)
    expect(existsSync(parent.path)).toBe(false)
  } finally {
    db.close()
  }
})

function makeTestRuntime(store: ReturnType<typeof createStore>, db: OrchestrationDb) {
  const provider = new LocalPtyProvider()
  const runtime = new OrcaRuntimeService(store, undefined, { getLocalProvider: () => provider })
  runtime.setOrchestrationDb(db)
  return runtime
}

const EMPTY_TERMINALS = { terminals: [], totalCount: 0, truncated: false }

function dispatchTestTask(runtime: OrcaRuntimeService, db: OrchestrationDb, targetHandle: string) {
  const task = db.createTask({ runId: 'run_legacy_local', spec: `Dispatch ${targetHandle}` })
  return dispatchTaskToWorker({
    db,
    runtime,
    task,
    targetHandle,
    baseDrift: null,
    coordinatorHandle: 'term_coordinator',
    worktree: undefined,
    onLog: () => {},
    onCircuitBroken: () => {},
    nestedWorkerMaxDepth: 1
  })
}

it.each(['local', 'ssh:fixture'] as const)(
  'fences same-host admission behind removal on %s',
  async (hostId) => {
    const { repo, repoPath, store, addWorktree } = await initRemovalRepo()
    const { id } = addWorktree('parent', undefined, hostId)
    const db = new OrchestrationDb(':memory:')
    const proceed = Promise.withResolvers<void>()
    const pending: Promise<unknown>[] = []
    try {
      const runtime = new OrcaRuntimeService(store)
      runtime.setOrchestrationDb(db)
      const parent = { ...(await runtime.showManagedWorktree(`id:${id}`)), hostId }
      const readEntered = Promise.withResolvers<void>()
      vi.spyOn(runtime, 'showManagedWorktree').mockResolvedValue(parent)
      vi.spyOn(runtime, 'resolveWorktreeRemovalTarget').mockResolvedValue({
        ...parent,
        registered: parent
      })
      vi.spyOn(runtime, 'readLiveWorkerWorktrees').mockImplementation(async () => {
        readEntered.resolve()
        await proceed.promise
        return []
      })
      vi.spyOn(runtime, 'removeManagedWorktree').mockResolvedValue({})
      const remove = connectRemovalCli(runtime, repoPath)
      const removal = remove(id)
      pending.push(removal.catch(() => undefined))
      await readEntered.promise

      let settled = false
      const admission = admitTestWorker(runtime, db, {
        spec: 'Start a child',
        worktree: 'new-child',
        creationTarget: {
          repoSelector: repo.id,
          parentWorktreeId: id,
          parentHostId: hostId,
          parentInstanceId: parent.instanceId
        }
      }).finally(() => {
        settled = true
      })
      const refused = expect(admission).rejects.toThrow('This workspace is being removed')
      pending.push(refused.catch(() => undefined))
      await new Promise<void>((resolve) => setImmediate(resolve))
      expect(settled).toBe(false)
      proceed.resolve()
      await removal
      await refused
    } finally {
      proceed.resolve()
      await Promise.allSettled(pending)
      db.close()
    }
  }
)

it('allows unrelated admissions while a child creation fences its parent removal', async () => {
  const { repo, repoPath, store, addWorktree } = await initRemovalRepo()
  const parentId = addWorktree('parent').id
  const otherId = addWorktree('other').id
  const movedChildId = addWorktree('moved-child').id
  const db = new OrchestrationDb(':memory:')
  const releaseCreate = Promise.withResolvers<void>()
  const createEntered = Promise.withResolvers<void>()
  const pending: Promise<unknown>[] = []
  try {
    const runtime = makeTestRuntime(store, db)
    const parentRow = await runtime.showManagedWorktree(`id:${parentId}`)
    const parentWorkspace = await runtime.showManagedTerminalWorkspace(`id:${parentId}`)
    const otherWorkspace = await runtime.showManagedTerminalWorkspace(`id:${otherId}`)

    const admitExisting = (spec: string) =>
      admitTestWorker(runtime, db, {
        spec,
        worktree: `id:${otherId}`,
        resolvedWorktree: otherWorkspace
      })
    const createTask = db.createTask({ runId: 'run_legacy_local', spec: 'Deferred child create' })
    const starting = db.createStartingWorkerDispatch({
      taskId: createTask.id,
      startOptions: {
        worktree: 'new-child',
        resolvedWorktreeId: null,
        parentWorkspaceId: parentId,
        parentHostId: 'local'
      },
      creator: { kind: 'system' },
      maxDepth: 1
    })
    const createdChild = addWorktree('deferred-child')
    runtime.invalidateWorktreeScanCacheForRepo(repo.id)
    const createdChildId = createdChild.id
    const createdChildRow = await runtime.showManagedWorktree(`id:${createdChildId}`)
    vi.spyOn(runtime, 'createManagedWorktree').mockImplementationOnce(async (createArgs) => {
      createEntered.resolve()
      await releaseCreate.promise
      createArgs.onWorkspaceCreated?.(createdChildId)
      store.setWorktreeLineage(hostWorktreeTarget({ id: createdChildId, hostId: 'local' }), {
        worktreeId: createdChildId,
        worktreeInstanceId: 'deferred-child',
        parentWorktreeId: parentId,
        parentWorktreeInstanceId: 'parent',
        origin: 'cli',
        capture: { source: 'explicit-cli-flag', confidence: 'explicit' },
        createdAt: 1
      })
      runtime.invalidateWorktreeScanCacheForRepo(repo.id)
      return { worktree: createdChildRow }
    })
    vi.spyOn(runtime, 'listTerminals').mockResolvedValue(EMPTY_TERMINALS)
    vi.spyOn(runtime, 'getTerminalWorktreeIdForHandle').mockImplementation((handle) =>
      handle === 'term_other' ? otherId : null
    )
    vi.spyOn(runtime, 'sendTerminalAgentPrompt').mockResolvedValue({
      handle: 'term_other',
      accepted: true,
      bytesWritten: 1
    })

    const placement = createWorkerWorktree({
      runtime,
      db,
      dispatchId: starting.dispatch.id,
      requestedWorktree: 'new-child',
      target: {
        repoSelector: repo.id,
        parentWorktreeId: parentId,
        parentHostId: 'local',
        parentInstanceId: parentRow.instanceId
      },
      params: { from: 'term_coordinator', name: 'deferred-child', setup: 'skip' },
      agent: 'codex',
      withAgentTerminal: false,
      effects: []
    })
    pending.push(placement.catch(() => undefined))
    await Promise.race([createEntered.promise, placement])

    const remove = connectRemovalCli(runtime, repoPath)
    let removalSettled = false
    const removal = remove(parentId).finally(() => {
      removalSettled = true
    })
    const fencedRemoval = expect(removal).rejects.toThrow(
      /(A worker start is in progress|Children may have live workers)/
    )
    pending.push(fencedRemoval.catch(() => undefined))
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(removalSettled).toBe(false)

    await expect(dispatchTestTask(runtime, db, 'term_other')).resolves.toBe('dispatched')

    await expect(admitExisting('unrelated-existing')).resolves.toBeDefined()
    await expect(
      admitTestWorker(runtime, db, {
        spec: 'unrelated-top-level',
        worktree: 'new-top-level',
        creationTarget: { repoSelector: repo.id }
      })
    ).resolves.toBeDefined()
    await expect(
      admitTestWorker(runtime, db, {
        spec: 'unrelated-child',
        worktree: 'new-child',
        creationTarget: {
          repoSelector: repo.id,
          parentWorktreeId: otherId,
          parentHostId: 'local',
          parentInstanceId: 'other'
        }
      })
    ).resolves.toBeDefined()

    releaseCreate.resolve()
    await placement
    await fencedRemoval
    db.failWorkerStart(starting.dispatch.id, 'agent_readiness', 'Fixture settled deferred start')

    db.db
      .prepare(
        `INSERT INTO worker_dispatches (dispatch_id, state, worktree_id) VALUES ('moved-live', 'ready', ?)`
      )
      .run(movedChildId)
    await runtime.updateManagedWorktreeMeta(`id:${movedChildId}`, {
      lineage: { parentWorktree: `id:${parentId}` }
    })
    await expect(remove(parentId)).rejects.toMatchObject({
      code: 'invalid_argument',
      message: expect.stringContaining(movedChildId)
    })

    // A refused removal clears its marker before releasing the lock, so a subsequent admission succeeds.
    await expect(
      admitTestWorker(runtime, db, {
        spec: 'after-refusal',
        worktree: `id:${parentId}`,
        resolvedWorktree: parentWorkspace
      })
    ).resolves.toBeDefined()
    store.setWorktreeMeta(hostWorktreeTarget({ id: otherId, hostId: 'local' }), {
      instanceId: 'other-rotated'
    })
    await expect(admitExisting('after-rotation')).rejects.toThrow('The workspace changed')
    await expect(
      admitTestWorker(runtime, db, {
        spec: 'stale-child-parent',
        worktree: 'new-child',
        creationTarget: {
          repoSelector: repo.id,
          parentWorktreeId: otherId,
          parentHostId: 'local',
          parentInstanceId: 'other'
        }
      })
    ).rejects.toThrow('The workspace changed')
  } finally {
    releaseCreate.resolve()
    await Promise.allSettled(pending)
    db.close()
  }
})

it('isolates same-ID local and SSH twins and fences reparenting before worktree_created', async () => {
  const { repo, repoPath, store, addWorktree, linkFolder } = await initRemovalRepo()
  const twin = addWorktree('twin')
  const published = addWorktree('published')
  const twinId = twin.id
  const publishedId = published.id
  store.setWorktreeMeta(hostWorktreeTarget({ id: twinId, hostId: 'ssh:fixture' }), {
    instanceId: 'twin-ssh'
  })
  const group = store.createProjectGroup({ name: 'TwinFolders', createdFrom: 'manual' })
  const folderPath = join(testState.dir, 'twin-folder')
  await mkdir(folderPath)
  const folder = store.createFolderWorkspace({ projectGroupId: group.id, folderPath })
  const folderKey = folderWorkspaceKey(folder.id)
  linkFolder(twin, folder.id)
  const db = new OrchestrationDb(':memory:')
  const releaseSshRead = Promise.withResolvers<void>()
  const sshReadEntered = Promise.withResolvers<void>()
  const publishedReady = Promise.withResolvers<void>()
  const releaseProvisioning = Promise.withResolvers<void>()
  const pending: Promise<unknown>[] = []
  try {
    db.db
      .prepare(
        `INSERT INTO worker_dispatches (dispatch_id, state, worktree_id) VALUES ('ssh-twin', 'ready', ?)`
      )
      .run(twinId)
    db.db
      .prepare(
        `INSERT INTO worker_terminal_resources (id, origin_dispatch_id, owner_dispatch_id, terminal_handle, host_scope)
         VALUES ('res-ssh', 'ssh-twin', 'ssh-twin', 'term_ssh_twin', '{"kind":"ssh","targetId":"fixture"}')`
      )
      .run()
    const runtime = makeTestRuntime(store, db)
    const localTwin = await runtime.showManagedTerminalWorkspace(`id:${twinId}`)
    const twinRecord = await runtime.showManagedWorktree(`id:${twinId}`)
    const publishedRow = await runtime.showManagedWorktree(`id:${publishedId}`)
    vi.spyOn(runtime, 'getTerminalWorktreeIdForHandle').mockImplementation((handle) =>
      handle === 'term_ssh_twin' || handle === 'term_local_twin' ? twinId : null
    )
    const auth = (
      handle: string,
      hostScope: { kind: 'local'; hostId: 'local' } | { kind: 'ssh'; targetId: string }
    ) => ({
      runtimeId: runtime.getRuntimeId(),
      terminalHandle: handle,
      ptyId: `pty_${handle}`,
      worktreeId: twinId,
      paneKey: null,
      processIncarnation: null,
      launchTokenHash: null,
      hostScope
    })
    vi.spyOn(runtime, 'getOrchestrationDispatchAuthority').mockImplementation((handle) =>
      handle === 'term_ssh_twin'
        ? auth(handle, { kind: 'ssh', targetId: 'fixture' })
        : handle === 'term_local_twin'
          ? auth(handle, { kind: 'local', hostId: 'local' })
          : null
    )
    vi.spyOn(runtime, 'sendTerminalAgentPrompt').mockResolvedValue({
      handle: 'term_ssh_twin',
      accepted: true,
      bytesWritten: 1
    })

    // SSH twin does not inherit local child's folder lineage: non-force removal of F succeeds,
    // and dispatches to SSH twin succeed during F's removal.
    const deleteFolder = runtime.deleteFolderWorkspace.bind(runtime)
    vi.spyOn(runtime, 'deleteFolderWorkspace').mockImplementationOnce(async (...args) => {
      await expect(dispatchTestTask(runtime, db, 'term_ssh_twin')).resolves.toBe('dispatched')
      return deleteFolder(...args)
    })
    const remove = connectRemovalCli(runtime, repoPath)
    await remove(folderKey)
    expect(store.getFolderWorkspace(folder.id)).toBeUndefined()
    await expect(
      admitTestWorker(runtime, db, {
        spec: 'deleted-folder-parent',
        worktree: 'new-child',
        creationTarget: { repoSelector: repo.id, parentFolderWorkspace: folderKey }
      })
    ).rejects.toThrow('The workspace changed')

    // Holding SSH W's removal lock/marker must not block admissions or dispatches into local W.
    const sshTwinRow = { ...twinRecord, hostId: 'ssh:fixture' as const, instanceId: 'twin-ssh' }
    const showSpy = vi.spyOn(runtime, 'showManagedWorktree').mockResolvedValue(sshTwinRow)
    const resolveSpy = vi.spyOn(runtime, 'resolveWorktreeRemovalTarget').mockResolvedValue({
      ...sshTwinRow,
      registered: sshTwinRow
    })
    vi.spyOn(runtime, 'readLiveWorkerWorktrees').mockImplementationOnce(async () => {
      sshReadEntered.resolve()
      await releaseSshRead.promise
      return []
    })
    vi.spyOn(runtime, 'removeManagedWorktree').mockResolvedValueOnce({})
    const sshRemoval = remove(twinId)
    pending.push(sshRemoval.catch(() => undefined))
    await sshReadEntered.promise
    await expect(dispatchTestTask(runtime, db, 'term_local_twin')).resolves.toBe('dispatched')
    await expect(
      admitTestWorker(runtime, db, {
        spec: 'Local twin admission',
        worktree: `id:${twinId}`,
        resolvedWorktree: localTwin
      })
    ).resolves.toBeDefined()
    releaseSshRead.resolve()
    await sshRemoval
    showSpy.mockRestore()
    resolveSpy.mockRestore()

    // Reparenting a newly published new-top-level checkout before worktree_created is caught via onWorkspaceCreated.
    const pendingFolder = store.createFolderWorkspace({ projectGroupId: group.id, folderPath })
    const pendingFolderKey = folderWorkspaceKey(pendingFolder.id)
    const topTask = db.createTask({ runId: 'run_legacy_local', spec: 'Start top-level worker' })
    const topStart = db.createStartingWorkerDispatch({
      taskId: topTask.id,
      startOptions: { worktree: 'new-top-level', resolvedWorktreeId: null },
      creator: { kind: 'system' },
      maxDepth: 1
    })
    vi.spyOn(runtime, 'createManagedWorktree').mockImplementationOnce(async (createArgs) => {
      createArgs.onWorkspaceCreated?.(publishedId)
      publishedReady.resolve()
      await releaseProvisioning.promise
      return { worktree: publishedRow }
    })
    vi.spyOn(runtime, 'listTerminals').mockResolvedValue(EMPTY_TERMINALS)
    const output = vi.spyOn(console, 'log').mockImplementation(() => {})
    const creating = createWorkerWorktree({
      runtime,
      db,
      dispatchId: topStart.dispatch.id,
      requestedWorktree: 'new-top-level',
      target: { repoSelector: repo.id },
      params: { from: 'term_coordinator', name: 'published', setup: 'skip' },
      agent: 'codex',
      withAgentTerminal: false,
      effects: []
    })
    pending.push(creating.catch(() => undefined))
    await Promise.race([publishedReady.promise, creating])
    await runtime.updateManagedWorktreeMeta(`id:${publishedId}`, {
      lineage: { parentWorktree: pendingFolderKey, matchFolderWorkspaces: true }
    })
    await expect(remove(pendingFolderKey)).rejects.toMatchObject({
      code: 'invalid_argument',
      message: expect.stringContaining(publishedId)
    })
    expect(store.getFolderWorkspace(pendingFolder.id)).toBeDefined()
    await remove(pendingFolderKey, true)
    expect(JSON.parse(output.mock.lastCall?.[0])).toMatchObject({
      result: { removed: true, detachedChildWorktreeIds: [publishedId] }
    })
    expect(store.getFolderWorkspace(pendingFolder.id)).toBeUndefined()
    releaseProvisioning.resolve()
    await creating
  } finally {
    releaseSshRead.resolve()
    releaseProvisioning.resolve()
    await Promise.allSettled(pending)
    db.close()
  }
})
