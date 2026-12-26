import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { BrowserWindow, IpcMainInvokeEvent } from 'electron'
import { afterEach, expect, it, vi } from 'vitest'
import { dispatch } from '../../../src/cli/dispatch/dispatch'
import { RuntimeClient } from '../../../src/cli/runtime/client'
import { RuntimeClientError } from '../../../src/cli/runtime/connection/types'
import { removeTree } from '../../../src/shared/file-write/windows-transient-lock-removal'
import { hostWorktreeTarget } from '../../../src/shared/worktree/host-qualified-identity'
import { composeWorktreeId } from '../../../src/shared/worktree/id'
import {
  classifyWorktreeRemovalFailure,
  LOCKED_WORKTREE_REMOVAL_PREFIX,
  UNSTOPPED_PTY_REMOVAL_PREFIX
} from '../../../src/shared/worktree/removal/removal'
import {
  folderWorkspaceKey,
  worktreeWorkspaceKey
} from '../../../src/shared/workspace/identity/workspace-scope'
import type { IpcHandleRegistrar } from '../../../src/main/ipc/lazy-ipc-handle-group'
import { registerWorktreeRemovalHandlers } from '../../../src/main/ipc/worktrees/removal/register-worktree-removal-handlers'
import { createWorktreeRemovalRegistry } from '../../../src/main/workspaces/removal/execution/worktree-removal-coordinator'
import { createSenderScopedRequestCancellations } from '../../../src/main/ipc/renderer-requests/sender-scoped-request-cancellation'
import { deleteLostContact } from '../../../src/main/runtime/workspaces/lifecycle/workspace-lifecycle-commands'
import { LiveChildWorkerRemovalRefusalError } from '../../../src/main/runtime/workspaces/removal/live-child-worker-refusal'
import {
  closeTestStores,
  createStore,
  makeRepo,
  testState
} from '../../../src/main/persistence/persistence-test-harness'
import type { StructuredAgentSessionHost } from '../../../src/main/native-chat/agent-session-wire/host/structured-agent-session-host'
import { setStructuredAgentSessionHost } from '../../../src/main/native-chat/agent-session-wire/host/structured-agent-session-registry'
import { structuredWorkerIdentities } from '../../../src/main/runtime/orchestration/terminal-authority/structured-sessions/structured-worker-identity'
import { LocalPtyProvider } from '../../../src/main/providers/local-pty/local-pty-provider'
import { OrcaRuntimeService } from '../../../src/main/runtime/orca-runtime'
import { registerBoundPty } from '../../../src/main/runtime/terminal/layout/bind-first-pane.test-fixture'
import { OrchestrationDb } from '../../../src/main/runtime/orchestration/db/orchestration-db'
import { RpcDispatcher } from '../../../src/main/runtime/rpc/dispatcher'
import { WORKTREE_METHODS } from '../../../src/main/runtime/rpc/methods/workspaces/worktree'
import { installRealWorkerThreadChildProcesses } from '../../../src/main/worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { loadWorktreeRemovalRecordsForStore } from '../../../src/main/workspaces/removal/worktree-removal-records-load'
import { closeWorktreeRemovalRecords } from '../../../src/main/workspaces/removal/worktree-removal-table'

installRealWorkerThreadChildProcesses()

afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  await closeWorktreeRemovalRecords()
  await closeTestStores()
  await removeTree(testState.dir)
})

async function setupFixture() {
  vi.stubEnv('ORCA_TERMINAL_HANDLE', '')
  vi.stubEnv('ORCA_PANE_KEY', '')
  vi.stubEnv('ORCA_SESSION_ID', '')

  testState.dir = await realpath(await mkdtemp(join(tmpdir(), 'orca-stale-dispatch-rm-')))
  const repoPath = join(testState.dir, 'repo')
  await mkdir(repoPath)
  const git = (...args: string[]): string =>
    execFileSync('git', args, { cwd: repoPath, windowsHide: true, encoding: 'utf8' }).trim()
  git('init', '-q')
  git('-c', 'user.name=T', '-c', 'user.email=t@e.invalid', 'commit', '--allow-empty', '-qm', 'seed')

  const store = createStore()
  await loadWorktreeRemovalRecordsForStore(store)
  const repo = makeRepo({ id: 'repo', path: repoPath })
  store.addRepo(repo)

  const db = new OrchestrationDb(':memory:')
  const provider = new LocalPtyProvider()
  const runtime = new OrcaRuntimeService(store, undefined, { getLocalProvider: () => provider })
  runtime.setOrchestrationDb(db)

  const rpc = new RpcDispatcher({ runtime, methods: WORKTREE_METHODS })
  const client = new RuntimeClient(testState.dir, undefined, null, 'test-host', 'orca')
  vi.spyOn(client, 'call').mockImplementation(async (method, params, options) => {
    const status = runtime.getStatus()
    if (method === 'status.get') {
      return { id: method, ok: true, result: status, _meta: { runtimeId: runtime.getRuntimeId() } }
    }
    const selection = options?.requestSelection
    const request = selection?.paramsForStatus(status) ?? params
    selection?.onDispatch?.()
    const reply = await rpc.dispatch({ id: method, authToken: 'test', method, params: request })
    if (!reply.ok) {
      throw new RuntimeClientError(reply.error.code, reply.error.message, reply.error.data)
    }
    return reply
  })

  const addWorktree = (name: string, parentDir = testState.dir) => {
    const path = join(parentDir, name)
    git('worktree', 'add', '-qb', name, path)
    const id = composeWorktreeId(repo.id, path)
    store.setWorktreeMeta(hostWorktreeTarget({ id, hostId: 'local' }), { instanceId: name })
    const head = git('-C', path, 'rev-parse', 'HEAD')
    return { id, path, branch: `refs/heads/${name}`, head }
  }

  const runRm = async (selector: string, force = false) => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    await dispatch(['worktree', 'rm'], {
      client,
      cwd: repoPath,
      flags: new Map<string, string | boolean>([
        ['worktree', selector],
        ['force', force]
      ]),
      json: true
    })
    return JSON.parse(String(log.mock.calls.at(-1)?.[0]))
  }

  return { repoPath, store, db, runtime, addWorktree, runRm }
}

function linkChild(
  store: ReturnType<typeof createStore>,
  parent: { id: string; instanceId: string },
  child: { id: string; instanceId: string }
): void {
  store.setWorktreeLineage(hostWorktreeTarget({ id: child.id, hostId: 'local' }), {
    worktreeId: child.id,
    worktreeInstanceId: child.instanceId,
    parentWorktreeId: parent.id,
    parentWorktreeInstanceId: parent.instanceId,
    origin: 'orchestration',
    capture: { source: 'orchestration-context', confidence: 'explicit' },
    createdAt: 1
  })
}

function insertWorker(
  db: OrchestrationDb,
  args: {
    dispatchId: string
    taskId: string
    state: string
    worktreeId: string
    handle: string
    processIncarnation?: string
  }
): void {
  db.db
    .prepare(
      `INSERT INTO dispatch_contexts (id, task_id, status, assignee_handle, process_incarnation)
       VALUES (?, ?, 'dispatched', ?, ?)`
    )
    .run(args.dispatchId, args.taskId, args.handle, args.processIncarnation ?? null)
  db.db
    .prepare(
      `INSERT INTO worker_dispatches (dispatch_id, state, worktree_id, agent_terminal_handle)
       VALUES (?, ?, ?, ?)`
    )
    .run(args.dispatchId, args.state, args.worktreeId, args.handle)
}

async function removeOverDesktopIpc(
  store: ReturnType<typeof createStore>,
  runtime: OrcaRuntimeService,
  worktreeId: string,
  approvedNestedWorktrees?: { path: string; head: string; branch: string }[]
): Promise<unknown> {
  const handlers = new Map<string, Parameters<IpcHandleRegistrar['handle']>[1]>()
  registerWorktreeRemovalHandlers(
    {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Test stub only registers IPC handler; BrowserWindow methods are unused when the guard refuses.
      mainWindow: {} as BrowserWindow,
      store,
      runtime,
      detectedWorktreeCancellations: createSenderScopedRequestCancellations(),
      worktreeRemovalsInFlight: createWorktreeRemovalRegistry()
    },
    {
      handle: (channel, listener) => {
        handlers.set(channel, listener)
      }
    }
  )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Empty invoke event is unused by worktrees:remove handler.
  const fakeEvent = {} as IpcMainInvokeEvent
  return handlers.get('worktrees:remove')!(fakeEvent, {
    worktreeId,
    force: true,
    approvedNestedWorktrees
  })
}

it('removes a worktree without --force when a stale context-only dispatch record exists', async () => {
  const { db, addWorktree, runRm } = await setupFixture()
  try {
    const target = addWorktree('target')
    db.db
      .prepare(
        `INSERT INTO dispatch_contexts (id, task_id, status, assignee_handle)
         VALUES ('stale-ctx', 'task-stale', 'dispatched', 'stale-terminal')`
      )
      .run()

    const output = await runRm(`id:${target.id}`)
    expect(output.result.removed).toBe(true)
    expect(existsSync(target.path)).toBe(false)
  } finally {
    db.close()
  }
})

it('allows removal for dead-handle, settled, and DB-error cases without blocking', async () => {
  const { store, db, runtime, addWorktree, runRm } = await setupFixture()
  try {
    // Unsettled dispatch whose handle has no live PTY does not block.
    const deadParent = addWorktree('dead-parent')
    const deadChild = addWorktree('dead-child')
    linkChild(
      store,
      { id: deadParent.id, instanceId: 'dead-parent' },
      { id: deadChild.id, instanceId: 'dead-child' }
    )
    insertWorker(db, {
      dispatchId: 'dead-ctx',
      taskId: 'task-dead',
      state: 'ready',
      worktreeId: deadChild.id,
      handle: 'term_missing'
    })
    expect((await runRm(`id:${deadParent.id}`)).result.removed).toBe(true)
    expect(existsSync(deadParent.path)).toBe(false)

    // Settled dispatch never blocks even if its PTY is still connected.
    const settledParent = addWorktree('settled-parent')
    const settledChild = addWorktree('settled-child')
    linkChild(
      store,
      { id: settledParent.id, instanceId: 'settled-parent' },
      { id: settledChild.id, instanceId: 'settled-child' }
    )
    runtime.registerPty('pty-settled-child', settledChild.id)
    const settledHandle = (await runtime.listTerminals(`id:${settledChild.id}`, 10)).terminals[0]!
      .handle
    insertWorker(db, {
      dispatchId: 'settled-ctx',
      taskId: 'task-settled',
      state: 'succeeded',
      worktreeId: settledChild.id,
      handle: settledHandle
    })
    expect((await runRm(`id:${settledParent.id}`)).result.removed).toBe(true)
    expect(existsSync(settledParent.path)).toBe(false)

    // Unreadable/throwing orchestration DB fails open with a warning (never "Could not verify"),
    // and childless removals skip opening or querying the orchestration DB altogether.
    const childless = addWorktree('childless-no-db')
    const getDbSpy = vi.spyOn(runtime.parts.orchestration, 'getExistingOrchestrationDb')
    expect((await runRm(`id:${childless.id}`)).result.removed).toBe(true)
    expect(getDbSpy).not.toHaveBeenCalled()
    getDbSpy.mockRestore()

    const dbErrParent = addWorktree('db-err-parent')
    const dbErrChild = addWorktree('db-err-child')
    linkChild(
      store,
      { id: dbErrParent.id, instanceId: 'db-err-parent' },
      { id: dbErrChild.id, instanceId: 'db-err-child' }
    )
    runtime.registerPty('pty-db-err-child', dbErrChild.id)
    await runtime.listTerminals(`id:${dbErrChild.id}`, 10)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(runtime.parts.orchestration, 'getExistingOrchestrationDb').mockImplementation(() => {
      throw new Error('unable to open database file')
    })
    expect((await runRm(`id:${dbErrParent.id}`)).result.removed).toBe(true)
    expect(existsSync(dbErrParent.path)).toBe(false)
    expect(warn).toHaveBeenCalledWith(
      'Workspace removal could not read child worker activity',
      expect.any(Error)
    )
  } finally {
    db.close()
  }
})

it('refuses parent removal across id/path/branch/name selectors and --force while child worker is live, then allows after exit', async () => {
  const { store, db, runtime, addWorktree, runRm } = await setupFixture()
  try {
    const parent = addWorktree('live-parent')
    const child = addWorktree('live-child')
    store.setWorktreeMeta(hostWorktreeTarget({ id: parent.id, hostId: 'local' }), {
      displayName: 'Live Parent'
    })
    linkChild(
      store,
      { id: parent.id, instanceId: 'live-parent' },
      { id: child.id, instanceId: 'live-child' }
    )
    runtime.registerPty('pty-live-child', child.id, null, {
      tabId: 'pty:pty-live-child',
      leafId: 'pty:pty-live-child',
      incarnationId: 'inc-live-1'
    })
    const handle = (await runtime.listTerminals(`id:${child.id}`, 10)).terminals[0]!.handle
    expect(runtime.getTerminalProcessIncarnation(handle)).toBe('pty-live-child:inc-live-1')
    insertWorker(db, {
      dispatchId: 'live-ctx',
      taskId: 'task-live-1',
      state: 'ready',
      worktreeId: child.id,
      handle,
      processIncarnation: runtime.getTerminalProcessIncarnation(handle) ?? undefined
    })

    const expected =
      'Cannot remove Live Parent: child workspace live-child has a running worker (task task-live-1). Stop the worker or wait for it to finish, then retry.'
    for (const [selector, force] of [
      [`id:${parent.id}`, false],
      [`id:${parent.id}`, true],
      [`path:${parent.path}`, false],
      ['branch:live-parent', false],
      ['name:Live Parent', false]
    ] as const) {
      await expect(runRm(selector, force)).rejects.toThrow(expected)
      expect(existsSync(parent.path)).toBe(true)
    }

    await runtime.onPtyExit('pty-live-child', 0)
    expect((await runRm(`id:${parent.id}`)).result.removed).toBe(true)
    expect(existsSync(parent.path)).toBe(false)
  } finally {
    db.close()
  }
})

it('refuses removing the workspace an unfinished worker runs in, then allows it once the worker reported', async () => {
  const { store, db, runtime, addWorktree, runRm } = await setupFixture()
  try {
    const target = addWorktree('maple-harbor')
    runtime.registerPty('pty-own', target.id)
    const handle = (await runtime.listTerminals(`id:${target.id}`, 10)).terminals[0]!.handle
    insertWorker(db, {
      dispatchId: 'ctx_own',
      taskId: 'task-own',
      state: 'ready',
      worktreeId: target.id,
      handle
    })
    db.db
      .prepare(
        `INSERT INTO tasks (id, spec, task_title, status) VALUES ('task-own', 'spec', 'Check the login page', 'dispatched')`
      )
      .run()
    const expected = `Cannot remove maple-harbor: its worker "Check the login page" has not finished. Close that worker's tab to stop it, or wait for it to finish. Then remove the workspace again. If it cannot be stopped, run \`orca orchestration worker-abandon --dispatch ctx_own\` first.`
    for (const force of [false, true]) {
      await expect(runRm(`id:${target.id}`, force)).rejects.toMatchObject({
        message: expected,
        data: { nextSteps: ['orca orchestration worker-stop --dispatch ctx_own'] }
      })
    }
    await expect(removeOverDesktopIpc(store, runtime, target.id)).rejects.toThrow(expected)
    expect(existsSync(target.path)).toBe(true)

    // A title is free text: it must not read as another refusal, which would offer Force Delete.
    db.db.prepare(`UPDATE tasks SET task_title = ?`).run(`${LOCKED_WORKTREE_REMOVAL_PREFIX}\rNow`)
    const quoted = await removeOverDesktopIpc(store, runtime, target.id).catch(String)
    expect(quoted).toContain('its worker "Worktree is locked by Git." has not finished.')
    const attempt = { force: false, allowUnverifiedPtyStop: false }
    expect(classifyWorktreeRemovalFailure(String(quoted), attempt, null)).toMatchObject({
      forceDeleteReason: null,
      locked: false
    })
    db.db.prepare(`UPDATE tasks SET task_title = 'Check the login page'`).run()

    // Told to stop, but its terminal stayed open: a second worker-stop would only fail.
    db.db.prepare(`UPDATE worker_dispatches SET state = 'stop_unknown'`).run()
    expect(() => runtime.assertNoLiveChildWorker(target.id, 'local')).not.toThrow()

    // The worker reported and sits idle at its prompt: its terminal is still connected.
    db.db.prepare(`UPDATE worker_dispatches SET state = 'succeeded'`).run()
    expect((await runRm(`id:${target.id}`)).result.removed).toBe(true)
    expect(existsSync(target.path)).toBe(false)
  } finally {
    db.close()
  }
})

it('refuses for an unfinished chat worker only, running or resting in an open tab, never for an ordinary chat', async () => {
  const { db, runtime, addWorktree } = await setupFixture()
  let tabOpen = true
  const sessionId = '33333333-3333-4333-8333-333333333333'
  const session = {
    sessionId,
    provider: 'claude',
    location: { workspaceId: '', executionHostId: 'local' },
    ownerObservation: { claimStatus: 'live' }
  }
  try {
    const target = addWorktree('chat-harbor')
    session.location.workspaceId = target.id
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the guard reads only these conversation and attachment lookups.
    setStructuredAgentSessionHost({
      deps: { store: { listConversations: () => [session], getConversation: () => session } },
      reads: { agentStarting: () => false },
      tabs: { isSessionTabVisible: () => tabOpen },
      hasSession: () => true
    } as unknown as StructuredAgentSessionHost)
    const check = () => runtime.assertNoLiveChildWorker(target.id, 'local')
    expect(check).not.toThrow()

    const handle = 'structworker_44444444-4444-4444-8444-444444444444'
    structuredWorkerIdentities.register({
      handle,
      sessionId,
      agent: 'claude',
      paneKey: 'tab_w:leaf_w',
      processIncarnation: `structured:${sessionId}`,
      worktreeId: target.id,
      hostScope: { kind: 'local', hostId: 'local' }
    })
    insertWorker(db, {
      dispatchId: 'ctx_chat',
      taskId: 'task-chat',
      state: 'ready',
      worktreeId: target.id,
      handle
    })
    expect(check).toThrow('Cannot remove chat-harbor: its worker "task-chat" has not finished.')

    // Windows spells one folder several ways.
    session.location.workspaceId = 'repo-1::C:/Work/Chat-Harbor'
    expect(() => runtime.assertNoLiveChildWorker('repo-1::c:\\work\\chat-harbor', 'local')).toThrow(
      'has not finished'
    )
    session.location.workspaceId = target.id

    // Resting until its question is answered: it blocks while its tab is open, and closing it unblocks.
    session.ownerObservation.claimStatus = 'released'
    expect(check).toThrow('has not finished')
    tabOpen = false
    expect(check).not.toThrow()
    session.ownerObservation.claimStatus = 'live'
    db.db.prepare(`UPDATE worker_dispatches SET state = 'succeeded'`).run()
    expect(check).not.toThrow()
  } finally {
    structuredWorkerIdentities.clear()
    setStructuredAgentSessionHost(null)
    db.close()
  }
})

it('refuses removing a parent while a child worker runs in a renderer-adopted visible tab', async () => {
  const { store, db, runtime, addWorktree, runRm } = await setupFixture()
  try {
    const parent = addWorktree('tab-parent')
    const child = addWorktree('tab-child')
    linkChild(
      store,
      { id: parent.id, instanceId: 'tab-parent' },
      { id: child.id, instanceId: 'tab-child' }
    )
    const tabId = '11111111-1111-4111-8111-111111111111'
    const leafId = '22222222-2222-4222-8222-222222222222'
    runtime.registerPty('pty-tab-child', child.id)
    await runtime.parts.graph.syncWindowGraph(1, {
      tabs: [{ tabId, worktreeId: child.id, title: 'Codex', activeLeafId: leafId, layout: null }],
      leaves: [{ tabId, worktreeId: child.id, leafId, paneRuntimeId: 1, ptyId: 'pty-tab-child' }]
    })
    const handle = (await runtime.listTerminals(`id:${child.id}`, 10)).terminals[0]!.handle
    insertWorker(db, {
      dispatchId: 'tab-ctx',
      taskId: 'task-tab-1',
      state: 'ready',
      worktreeId: child.id,
      handle
    })

    await expect(runRm(`id:${parent.id}`, true)).rejects.toThrow(
      'Cannot remove tab-parent: child workspace tab-child has a running worker (task task-tab-1).'
    )
    expect(existsSync(parent.path)).toBe(true)

    await runtime.onPtyExit('pty-tab-child', 0)
    expect((await runRm(`id:${parent.id}`)).result.removed).toBe(true)
    expect(existsSync(parent.path)).toBe(false)
  } finally {
    db.close()
  }
})

it('guards nested A -> B -> C before deleting any child (CLI and desktop IPC), while allowing removing A when B is kept', async () => {
  const { store, db, runtime, addWorktree } = await setupFixture()
  try {
    // 1. Nested checkout: B lives inside A's directory, and C is a lineage child of B with a live worker.
    const outer = addWorktree('nested-a')
    const middle = addWorktree('nested-b', outer.path)
    const leaf = addWorktree('nested-c')
    linkChild(
      store,
      { id: middle.id, instanceId: 'nested-b' },
      { id: leaf.id, instanceId: 'nested-c' }
    )
    runtime.registerPty('pty-nested-c', leaf.id)
    const leafHandle = (await runtime.listTerminals(`id:${leaf.id}`, 10)).terminals[0]!.handle
    insertWorker(db, {
      dispatchId: 'nested-ctx',
      taskId: 'task-nested',
      state: 'ready',
      worktreeId: leaf.id,
      handle: leafHandle
    })

    const approved = [
      { path: middle.path, head: middle.head, branch: middle.branch },
      { path: outer.path, head: outer.head, branch: outer.branch }
    ]
    await expect(
      runtime.parts.workspaceRemoval.nestedWorktreeRemoval.remove(`id:${outer.id}`, approved, {
        force: true
      })
    ).rejects.toThrow(
      'Cannot remove nested-b: child workspace nested-c has a running worker (task task-nested).'
    )
    expect(existsSync(middle.path)).toBe(true)
    expect(existsSync(outer.path)).toBe(true)

    // Desktop IPC inner remove() refuses the same nested A -> B -> C plan before touching disk.
    await expect(removeOverDesktopIpc(store, runtime, outer.id, approved)).rejects.toThrow(
      'Cannot remove nested-b: child workspace nested-c has a running worker (task task-nested).'
    )
    expect(existsSync(middle.path)).toBe(true)
    expect(existsSync(outer.path)).toBe(true)

    // 2. Removing A while grandchild C runs under a KEPT B is allowed.
    const keptA = addWorktree('kept-a')
    const keptB = addWorktree('kept-b')
    const keptC = addWorktree('kept-c')
    linkChild(store, { id: keptA.id, instanceId: 'kept-a' }, { id: keptB.id, instanceId: 'kept-b' })
    linkChild(store, { id: keptB.id, instanceId: 'kept-b' }, { id: keptC.id, instanceId: 'kept-c' })
    runtime.registerPty('pty-kept-c', keptC.id)
    const keptHandle = (await runtime.listTerminals(`id:${keptC.id}`, 10)).terminals[0]!.handle
    insertWorker(db, {
      dispatchId: 'kept-ctx',
      taskId: 'task-kept-c',
      state: 'ready',
      worktreeId: keptC.id,
      handle: keptHandle
    })
    await expect(
      runtime.removeManagedWorktree(`id:${keptA.id}`, { waitForBackgroundRemoval: true })
    ).resolves.toMatchObject({})
    expect(existsSync(keptA.path)).toBe(false)
    expect(existsSync(keptB.path)).toBe(true)
  } finally {
    db.close()
  }
})

it('guards folder workspaces, SSH twins, Windows casing, recreated parents, and deleteLostContact', async () => {
  const { store, db, runtime, addWorktree } = await setupFixture()
  try {
    // 1. Folder workspace parent (including cross-host SSH folder & ancestor project-group delete) refused until child worker exits.
    const ancestorGroup = store.createProjectGroup({
      name: 'Ancestor Group',
      parentPath: testState.dir,
      createdFrom: 'manual'
    })
    const group = store.createProjectGroup({
      name: 'Group',
      parentPath: testState.dir,
      parentGroupId: ancestorGroup.id,
      connectionId: 'ssh-folder-box',
      createdFrom: 'manual'
    })
    const folder = store.createFolderWorkspace({
      projectGroupId: group.id,
      name: 'Parent Folder',
      folderPath: testState.dir,
      connectionId: 'ssh-folder-box'
    })
    const folderChild = addWorktree('folder-child')
    store.setFolderParentLineage(hostWorktreeTarget({ id: folderChild.id, hostId: 'local' }), {
      childWorkspaceKey: worktreeWorkspaceKey(folderChild.id),
      childInstanceId: 'folder-child',
      parentWorkspaceKey: folderWorkspaceKey(folder.id),
      origin: 'orchestration',
      capture: { source: 'orchestration-context', confidence: 'explicit' },
      createdAt: 1
    })
    runtime.registerPty('pty-folder-child', folderChild.id)
    const folderHandle = (await runtime.listTerminals(`id:${folderChild.id}`, 10)).terminals[0]!
      .handle
    insertWorker(db, {
      dispatchId: 'folder-ctx',
      taskId: 'task-folder',
      state: 'ready',
      worktreeId: folderChild.id,
      handle: folderHandle
    })
    // Structured-worker row in the same DB must not trigger structured refusal lookups or false blocks.
    insertWorker(db, {
      dispatchId: 'structured-ctx',
      taskId: 'task-structured',
      state: 'ready',
      worktreeId: folderChild.id,
      handle: 'dispatch:structured-ctx'
    })
    await expect(runtime.deleteFolderWorkspace(folder.id)).rejects.toThrow(
      'Cannot remove Parent Folder: child workspace folder-child has a running worker (task task-folder).'
    )
    await expect(runtime.deleteProjectGroup(group.id)).rejects.toThrow(
      'Cannot remove Parent Folder: child workspace folder-child has a running worker (task task-folder).'
    )
    await expect(runtime.deleteProjectGroup(ancestorGroup.id)).rejects.toThrow(
      'Cannot remove Parent Folder: child workspace folder-child has a running worker (task task-folder).'
    )
    const botFolder = store.createFolderWorkspace({
      projectGroupId: group.id,
      name: 'Bot Home',
      folderPath: testState.dir
    })
    store.setFolderParentLineage(hostWorktreeTarget({ id: folderChild.id, hostId: 'local' }), {
      childWorkspaceKey: worktreeWorkspaceKey(folderChild.id),
      childInstanceId: 'folder-child',
      parentWorkspaceKey: folderWorkspaceKey(botFolder.id),
      origin: 'orchestration',
      capture: { source: 'orchestration-context', confidence: 'explicit' },
      createdAt: 1
    })
    await expect(
      runtime.deleteFolderWorkspace(botFolder.id, { allowBotHome: true })
    ).resolves.toMatchObject({ deleted: true })
    await runtime.onPtyExit('pty-folder-child', 0)
    await expect(runtime.deleteFolderWorkspace(folder.id)).resolves.toMatchObject({ deleted: true })

    // 2. SSH twin PTY never blocks a local parent with the same worktree id.
    const twinParent = addWorktree('twin-parent')
    const twinChild = addWorktree('twin-child')
    linkChild(
      store,
      { id: twinParent.id, instanceId: 'twin-parent' },
      { id: twinChild.id, instanceId: 'twin-child' }
    )
    runtime.registerPty('pty-ssh-twin', twinChild.id, 'ssh-box')
    const sshHandle = (await runtime.listTerminals(`id:${twinChild.id}`, 10)).terminals[0]!.handle
    insertWorker(db, {
      dispatchId: 'ssh-twin-ctx',
      taskId: 'task-ssh-twin',
      state: 'ready',
      worktreeId: twinChild.id,
      handle: sshHandle
    })
    expect(() => runtime.assertNoLiveChildWorker(twinParent.id, 'local')).not.toThrow()
    expect(() => runtime.assertNoLiveChildWorker(twinParent.id, 'ssh:ssh-box')).toThrow(
      LiveChildWorkerRemovalRefusalError
    )

    // 3. Windows path casing: differently-cased target & dispatch worktree_id refuse; recreated parent passes.
    const winParent = 'repo::C:/LiveParent'
    const winChild = 'repo::C:/LiveChild'
    store.setWorktreeMeta(hostWorktreeTarget({ id: winParent, hostId: 'local' }), {
      instanceId: 'win-parent-1'
    })
    linkChild(
      store,
      { id: winParent, instanceId: 'win-parent-1' },
      { id: winChild, instanceId: 'win-child-1' }
    )
    runtime.registerPty('pty-win-child', winChild)
    const winHandle = (await runtime.listTerminals(`id:${winChild}`, 10)).terminals[0]!.handle
    insertWorker(db, {
      dispatchId: 'win-ctx',
      taskId: 'task-win',
      state: 'ready',
      worktreeId: 'repo::c:/livechild',
      handle: winHandle
    })
    expect(() => runtime.assertNoLiveChildWorker('repo::c:/liveparent', 'local')).toThrow(
      LiveChildWorkerRemovalRefusalError
    )
    // Recreated parent (different instanceId under canonical C:/ casing) is not blocked even via lowercase target.
    store.setWorktreeMeta(hostWorktreeTarget({ id: winParent, hostId: 'local' }), {
      instanceId: 'win-parent-2'
    })
    expect(() => runtime.assertNoLiveChildWorker('repo::c:/liveparent', 'local')).not.toThrow()

    // Windows PTY filed with lowercase drive/path still matches canonical lineage & dispatch.
    const winPtyParent = 'repo::C:/PtyCaseParent'
    const winPtyChild = 'repo::C:/PtyCaseChild'
    store.setWorktreeMeta(hostWorktreeTarget({ id: winPtyParent, hostId: 'local' }), {
      instanceId: 'win-pty-parent'
    })
    linkChild(
      store,
      { id: winPtyParent, instanceId: 'win-pty-parent' },
      { id: winPtyChild, instanceId: 'win-pty-child' }
    )
    runtime.registerPty('pty-win-lower', 'repo::c:/ptycasechild')
    const winLowerHandle = (await runtime.listTerminals('id:repo::c:/ptycasechild', 10))
      .terminals[0]!.handle
    insertWorker(db, {
      dispatchId: 'win-lower-ctx',
      taskId: 'task-win-lower',
      state: 'ready',
      worktreeId: winPtyChild,
      handle: winLowerHandle
    })
    expect(() => runtime.assertNoLiveChildWorker(winPtyParent, 'local')).toThrow(
      LiveChildWorkerRemovalRefusalError
    )
    // Unrelated Windows workers with minted handles trigger zero orchestration DB requests on a childless target.
    const unrelatedDbSpy = vi.spyOn(runtime.parts.orchestration, 'getExistingOrchestrationDb')
    expect(() =>
      runtime.assertNoLiveChildWorker('other-repo::C:/UnrelatedTarget', 'local')
    ).not.toThrow()
    expect(unrelatedDbSpy).not.toHaveBeenCalled()
    unrelatedDbSpy.mockRestore()

    // Legacy upgraded profile with only worktreeLineageById (no workspaceLineageByChildKey mirror) still refuses.
    const legacyParent = addWorktree('legacy-parent')
    const legacyChild = addWorktree('legacy-child')
    linkChild(
      store,
      { id: legacyParent.id, instanceId: 'legacy-parent' },
      { id: legacyChild.id, instanceId: 'legacy-child' }
    )
    store.removeWorkspaceLineage(
      (row) => row.childWorkspaceKey === worktreeWorkspaceKey(legacyChild.id)
    )
    runtime.registerPty('pty-legacy-child', legacyChild.id)
    const legacyHandle = (await runtime.listTerminals(`id:${legacyChild.id}`, 10)).terminals[0]!
      .handle
    insertWorker(db, {
      dispatchId: 'legacy-ctx',
      taskId: 'task-legacy',
      state: 'ready',
      worktreeId: legacyChild.id,
      handle: legacyHandle
    })
    expect(() => runtime.assertNoLiveChildWorker(legacyParent.id, 'local')).toThrow(
      LiveChildWorkerRemovalRefusalError
    )

    // Replaced preallocated handle on the same connected PTY incarnation still refuses via the retained handle record.
    const rebindParent = addWorktree('rebind-parent')
    const rebindChild = addWorktree('rebind-child')
    linkChild(
      store,
      { id: rebindParent.id, instanceId: 'rebind-parent' },
      { id: rebindChild.id, instanceId: 'rebind-child' }
    )
    const rebindPtyId = 'pty-rebind-child'
    const originalHandle = 'term_rebind_original'
    const replacementHandle = 'term_rebind_replacement'
    registerBoundPty(runtime, rebindPtyId, rebindChild.id, null, {
      tabId: 'tab-rebind',
      leafId: '11111111-1111-4111-8111-111111111111',
      incarnationId: 'inc-rebind',
      terminalHandle: originalHandle
    })
    await runtime.parts.graph.syncWindowGraph(1, {
      tabs: [
        {
          tabId: 'tab-rebind',
          worktreeId: rebindChild.id,
          title: 'Terminal',
          activeLeafId: '11111111-1111-4111-8111-111111111111',
          layout: null
        }
      ],
      leaves: [
        {
          tabId: 'tab-rebind',
          leafId: '11111111-1111-4111-8111-111111111111',
          ptyId: rebindPtyId,
          worktreeId: rebindChild.id,
          paneRuntimeId: 1
        }
      ]
    })
    insertWorker(db, {
      dispatchId: 'rebind-ctx',
      taskId: 'task-rebind',
      state: 'ready',
      worktreeId: rebindChild.id,
      handle: originalHandle,
      processIncarnation: `${rebindPtyId}:inc-rebind`
    })
    registerBoundPty(runtime, rebindPtyId, rebindChild.id, null, {
      tabId: 'tab-rebind',
      leafId: '11111111-1111-4111-8111-111111111111',
      incarnationId: 'inc-rebind',
      terminalHandle: replacementHandle
    })
    expect((await runtime.listTerminals(`id:${rebindChild.id}`, 10)).terminals[0]?.handle).toBe(
      replacementHandle
    )
    expect(() => runtime.assertNoLiveChildWorker(rebindParent.id, 'local')).toThrow(
      LiveChildWorkerRemovalRefusalError
    )
    // A new incarnation retires the predecessor handle record and stops refusing.
    registerBoundPty(runtime, rebindPtyId, rebindChild.id, null, {
      tabId: 'tab-rebind',
      leafId: '11111111-1111-4111-8111-111111111111',
      incarnationId: 'inc-rebind-2',
      terminalHandle: 'term_rebind_next_incarnation'
    })
    expect(() => runtime.assertNoLiveChildWorker(rebindParent.id, 'local')).not.toThrow()

    // 4. deleteLostContact classifies refusal definitely even if a workspace label quotes a PTY marker.
    expect(
      deleteLostContact(
        new LiveChildWorkerRemovalRefusalError(
          `Cannot remove ${UNSTOPPED_PTY_REMOVAL_PREFIX} x: child workspace y has a running worker`
        )
      )
    ).toBe(false)
  } finally {
    await new Promise((resolve) => setImmediate(resolve))
    db.close()
  }
})
