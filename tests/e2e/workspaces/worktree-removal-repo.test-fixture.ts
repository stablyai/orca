import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, vi } from 'vitest'
import { removeTree } from '../../../src/shared/file-write/windows-transient-lock-removal'
import { hostWorktreeTarget } from '../../../src/shared/worktree/host-qualified-identity'
import { composeWorktreeId } from '../../../src/shared/worktree/id'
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
import { OrcaRuntimeService } from '../../../src/main/runtime/orca-runtime'
import type { OrchestrationDb } from '../../../src/main/runtime/orchestration/db/orchestration-db'
import { installRealWorkerThreadChildProcesses } from '../../../src/main/worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { loadWorktreeRemovalRecordsForStore } from '../../../src/main/workspaces/removal/worktree-removal-records-load'
import { closeWorktreeRemovalRecords } from '../../../src/main/workspaces/removal/worktree-removal-table'

export function installRemovalRepoFixture(): void {
  installRealWorkerThreadChildProcesses()
  afterEach(async () => {
    vi.restoreAllMocks()
    await closeWorktreeRemovalRecords()
    await closeTestStores()
    await removeTree(testState.dir)
  })
}

export async function initRemovalRepo() {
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
export function makeRemovalRuntime(store: ReturnType<typeof createStore>, db?: OrchestrationDb) {
  const provider = new LocalPtyProvider()
  const runtime = new OrcaRuntimeService(store, undefined, { getLocalProvider: () => provider })
  if (db) {
    runtime.setOrchestrationDb(db)
  }
  return runtime
}
