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
import { admitLocalWorkspaceWorker } from '../../../src/main/runtime/rpc/methods/orchestration/worker/start/local-worker-start-dispatch'
import { createWorkerLaunchReceipt } from '../../../src/main/runtime/rpc/methods/orchestration/worker/start/launch/worker-launch-preferences'
import type { AgentLaunchModeReceipt } from '../../../src/shared/agent-launch/contracts/agent-launch-intent'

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
  git(
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.invalid',
    'commit',
    '--allow-empty',
    '-qm',
    'seed'
  )
  const store = createStore()
  await loadWorktreeRemovalRecordsForStore(store)
  const repo = makeRepo({ id: 'repo', path: repoPath })
  store.addRepo(repo)
  return { git, repo, repoPath, store }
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
    const reply = await rpc.dispatch({
      id: method,
      authToken: 'test',
      method,
      params:
        isLegacyHost() && request && typeof request === 'object'
          ? { ...request, reportDetachedChildren: undefined }
          : request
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

it('refuses a live child, reports explicit detachment, and accepts a settled child', async () => {
  const { git, repo, repoPath, store } = await initRemovalRepo()
  function addWorktree(name: string, parent?: { id: string; name: string }) {
    const path = join(testState.dir, name)
    git('worktree', 'add', '-qb', name, path)
    const id = composeWorktreeId(repo.id, path)
    const target = hostWorktreeTarget({ id, hostId: 'local' })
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
  const parent = addWorktree('parent')
  const liveChild = addWorktree('live-child', parent)
  const settledParent = addWorktree('settled-parent')
  const settledChild = addWorktree('settled-child', settledParent)
  const group = store.createProjectGroup({ name: 'Folders', createdFrom: 'manual' })
  const folderPath = join(testState.dir, 'folder-parent')
  await mkdir(folderPath)
  const folder = store.createFolderWorkspace({ projectGroupId: group.id, folderPath })
  const folderChild = addWorktree('folder-child')
  const folderKey = folderWorkspaceKey(folder.id)
  const folderChildKey = worktreeWorkspaceKey(folderChild.id)
  store.setFolderParentLineage(hostWorktreeTarget({ id: folderChild.id, hostId: 'local' }), {
    childWorkspaceKey: folderChildKey,
    childInstanceId: folderChild.name,
    parentWorkspaceKey: folderKey,
    parentInstanceId: folder.id,
    origin: 'cli',
    capture: { source: 'explicit-cli-flag', confidence: 'explicit' },
    createdAt: 1
  })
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
    const provider = new LocalPtyProvider()
    const runtime = new OrcaRuntimeService(store, undefined, { getLocalProvider: () => provider })
    runtime.setOrchestrationDb(db)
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

    const showWorktree = runtime.showManagedWorktree.bind(runtime)
    let lateChild: ReturnType<typeof addWorktree> | undefined
    const showForForce = vi
      .spyOn(runtime, 'showManagedWorktree')
      .mockImplementation(async (...args) => {
        const row = await showWorktree(...args)
        if (row.id === parent.id && !lateChild) {
          lateChild = addWorktree('late-child', parent)
          runtime.invalidateWorktreeScanCacheForRepo(repo.id)
        }
        return row
      })
    await remove(parent.id, true)
    showForForce.mockRestore()
    expect(JSON.parse(output.mock.lastCall?.[0])).toMatchObject({
      result: {
        removed: true,
        detachedChildWorktreeIds: expect.arrayContaining([liveChild.id, lateChild?.id])
      }
    })
    expect(lateChild && existsSync(lateChild.path)).toBe(true)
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
    await expect(remove(settledParent.id)).rejects.toMatchObject({
      code: 'invalid_argument',
      message: expect.stringContaining(settledChild.id)
    })
    show.mockRestore()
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
    const removeOnHost = runtime.removeManagedWorktree.bind(runtime)
    const blockDelete = vi
      .spyOn(runtime, 'removeManagedWorktree')
      .mockImplementationOnce(async (...args) => {
        const task = db.createTask({
          runId: 'run_legacy_local',
          spec: 'Coordinator dispatch during removal'
        })
        await expect(
          dispatchTaskToWorker({
            db,
            runtime,
            task,
            targetHandle: 'term_injected',
            baseDrift: null,
            coordinatorHandle: 'term_coordinator',
            worktree: undefined,
            onLog: () => {},
            onCircuitBroken: () => {},
            nestedWorkerMaxDepth: 1
          })
        ).rejects.toThrow('This workspace is being removed')
        expect(db.getTask(task.id)?.status).toBe('ready')
        return removeOnHost(...args)
      })
    await remove(settledParent.id)
    blockDelete.mockRestore()
    expect(existsSync(settledParent.path)).toBe(false)
    expect(existsSync(settledChild.path)).toBe(true)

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
    expect(store.getWorkspaceLineage(folderChildKey)).toBeUndefined()

    const legacyFolder = store.createFolderWorkspace({ projectGroupId: group.id, folderPath })
    const legacyFolderKey = folderWorkspaceKey(legacyFolder.id)
    store.setFolderParentLineage(hostWorktreeTarget({ id: folderChild.id, hostId: 'local' }), {
      childWorkspaceKey: folderChildKey,
      childInstanceId: folderChild.name,
      parentWorkspaceKey: legacyFolderKey,
      parentInstanceId: legacyFolder.id,
      origin: 'cli',
      capture: { source: 'explicit-cli-flag', confidence: 'explicit' },
      createdAt: 1
    })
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
  const { git, repo, repoPath, store } = await initRemovalRepo()
  const parentPath = join(testState.dir, 'parent')
  const otherPath = join(testState.dir, 'other')
  git('worktree', 'add', '-qb', 'parent', parentPath)
  git('worktree', 'add', '-qb', 'other', otherPath)
  const parentId = composeWorktreeId(repo.id, parentPath)
  const otherId = composeWorktreeId(repo.id, otherPath)
  const db = new OrchestrationDb(':memory:')
  try {
    const task = db.createTask({ runId: 'run_legacy_local', spec: 'Start a child worker' })
    db.createStartingWorkerDispatch({
      taskId: task.id,
      startOptions: {
        worktree: 'new-child',
        resolvedWorktreeId: null,
        ...(recordsParent ? { parentWorkspaceId: parentId, parentHostId: 'local' } : {})
      },
      creator: { kind: 'system' },
      maxDepth: 1
    })
    const provider = new LocalPtyProvider()
    const runtime = new OrcaRuntimeService(store, undefined, { getLocalProvider: () => provider })
    runtime.setOrchestrationDb(db)
    const remove = connectRemovalCli(runtime, repoPath)
    const inProgress = { message: expect.stringContaining('A worker start is in progress') }
    await expect(remove(parentId)).rejects.toMatchObject(inProgress)
    expect(existsSync(parentPath)).toBe(true)
    if (recordsParent) {
      await remove(otherId)
      expect(existsSync(otherPath)).toBe(false)
    } else {
      await expect(remove(otherId)).rejects.toMatchObject(inProgress)
      expect(existsSync(otherPath)).toBe(true)
    }
    await remove(parentId, true)
    expect(existsSync(parentPath)).toBe(false)
  } finally {
    db.close()
  }
})

it.each(['local', 'ssh:fixture'] as const)(
  'reads the admitted worker after the parent lock is released on %s',
  async (hostId) => {
    const { git, repo, repoPath, store } = await initRemovalRepo()
    const path = join(testState.dir, 'parent')
    git('worktree', 'add', '-qb', 'parent', path)
    const id = composeWorktreeId(repo.id, path)
    store.setWorktreeMeta(hostWorktreeTarget({ id, hostId: 'local' }), { instanceId: 'parent' })
    const db = new OrchestrationDb(':memory:')
    const proceed = Promise.withResolvers<void>()
    try {
      const runtime = new OrcaRuntimeService(store)
      runtime.setOrchestrationDb(db)
      const live = await runtime.showManagedWorktree(`id:${id}`)
      const parent = { ...live, hostId }
      const admissionRead = Promise.withResolvers<void>()
      const removalRead = Promise.withResolvers<void>()
      let resolvingAdmission = true
      vi.spyOn(runtime, 'showManagedWorktree').mockImplementation(
        async (_selector, _host, options) => {
          if (options?.matchFolders) {
            if (resolvingAdmission) {
              resolvingAdmission = false
              admissionRead.resolve()
              await proceed.promise
            } else {
              removalRead.resolve()
            }
          }
          return parent
        }
      )
      const params = {
        from: 'term_coordinator',
        agent: 'codex' as const,
        spec: 'Start a child',
        worktree: 'new-child'
      }
      const mode: AgentLaunchModeReceipt = {
        mode: 'terminal',
        preferred: 'terminal',
        reason: 'user_default',
        detail: 'Use a terminal.'
      }
      const admission = admitLocalWorkspaceWorker(
        {
          params,
          runtime,
          db,
          bindRun: () => db.getRun('run_legacy_local')!,
          taskDeps: undefined,
          coordinator: null,
          mode,
          parentPermission: undefined
        },
        {
          params,
          mode,
          requestedWorktree: 'new-child',
          createsWorktree: true,
          resolvedWorktreeId: undefined,
          creationTarget: {
            repoSelector: repo.id,
            parentWorktreeId: id,
            parentHostId: hostId,
            parentInstanceId: parent.instanceId
          },
          agent: 'codex',
          launchReceipt: createWorkerLaunchReceipt({ agent: 'codex' })
        },
        undefined
      )
      await admissionRead.promise
      const reads = vi.spyOn(runtime, 'readLiveWorkerWorktrees')
      const remove = connectRemovalCli(runtime, repoPath)
      const removal = expect(remove(id)).rejects.toThrow('A worker start is in progress')
      await removalRead.promise
      await new Promise<void>((resolve) => setImmediate(resolve))
      expect(reads).not.toHaveBeenCalled()
      proceed.resolve()
      await admission
      await removal
      expect(existsSync(path)).toBe(true)
    } finally {
      proceed.resolve()
      db.close()
    }
  }
)
