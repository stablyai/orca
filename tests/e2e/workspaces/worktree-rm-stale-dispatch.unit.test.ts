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
import {
  closeTestStores,
  createStore,
  makeRepo,
  testState
} from '../../../src/main/persistence/persistence-test-harness'
import { LocalPtyProvider } from '../../../src/main/providers/local-pty/local-pty-provider'
import { OrcaRuntimeService } from '../../../src/main/runtime/orca-runtime'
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

it('removes a worktree without --force when a stale context-only dispatch record exists', async () => {
  vi.stubEnv('ORCA_TERMINAL_HANDLE', '')
  vi.stubEnv('ORCA_PANE_KEY', '')
  vi.stubEnv('ORCA_SESSION_ID', '')

  testState.dir = await realpath(await mkdtemp(join(tmpdir(), 'orca-stale-dispatch-rm-')))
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

  const targetPath = join(testState.dir, 'target')
  git('worktree', 'add', '-qb', 'target', targetPath)
  const targetId = composeWorktreeId(repo.id, targetPath)
  store.setWorktreeMeta(hostWorktreeTarget({ id: targetId, hostId: 'local' }), {
    instanceId: 'target'
  })

  const db = new OrchestrationDb(':memory:')
  try {
    db.db
      .prepare(
        `INSERT INTO dispatch_contexts (id, task_id, status, assignee_handle)
         VALUES ('stale-ctx', 'task-stale', 'dispatched', 'stale-terminal')`
      )
      .run()

    const provider = new LocalPtyProvider()
    const runtime = new OrcaRuntimeService(store, undefined, { getLocalProvider: () => provider })
    runtime.setOrchestrationDb(db)

    const rpc = new RpcDispatcher({ runtime, methods: WORKTREE_METHODS })
    const client = new RuntimeClient(testState.dir, undefined, null, 'test-host', 'orca')
    vi.spyOn(client, 'call').mockImplementation(async (method, params, options) => {
      const status = runtime.getStatus()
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
        params: request
      })
      if (!reply.ok) {
        throw new RuntimeClientError(reply.error.code, reply.error.message, reply.error.data)
      }
      return reply
    })

    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    await dispatch(['worktree', 'rm'], {
      client,
      cwd: repoPath,
      flags: new Map<string, string | boolean>([
        ['worktree', `id:${targetId}`],
        ['force', false]
      ]),
      json: true
    })

    const output = JSON.parse(String(log.mock.calls.at(-1)?.[0]))
    expect(output.result.removed).toBe(true)
    expect(existsSync(targetPath)).toBe(false)
  } finally {
    db.close()
  }
})
