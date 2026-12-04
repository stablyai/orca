import { existsSync } from 'node:fs'
import { expect, it } from 'vitest'
import { removeTree } from '../../../src/shared/file-write/windows-transient-lock-removal'
import { OrchestrationDb } from '../../../src/main/runtime/orchestration/db/orchestration-db'
import { RpcDispatcher } from '../../../src/main/runtime/rpc/dispatcher'
import { WORKTREE_METHODS } from '../../../src/main/runtime/rpc/methods/workspaces/worktree'
import {
  lifecycleWorkspaceKey,
  withRevalidatedWorkerScope
} from '../../../src/main/runtime/workspaces/lifecycle/workspace-worker-lifecycle'
import {
  initRemovalRepo,
  installRemovalRepoFixture,
  makeRemovalRuntime
} from './worktree-removal-repo.test-fixture'

installRemovalRepoFixture()

it('forces removal of a worktree omitted from the Git catalog', async () => {
  const { git, store, addWorktree } = await initRemovalRepo()
  const stale = addWorktree('stale')
  await removeTree(stale.path)
  git('worktree', 'prune', '--expire=now')
  const runtime = makeRemovalRuntime(store)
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

it('includes a child created while host-pinned removal waits to read the checkout', async () => {
  const { repo, store, addWorktree } = await initRemovalRepo()
  const parent = addWorktree('parent')
  const child = addWorktree('child', parent)
  const db = new OrchestrationDb(':memory:')
  const runtime = makeRemovalRuntime(store, db)
  let removal: ReturnType<RpcDispatcher['dispatch']> | undefined
  try {
    const selector = `id:${parent.id}`
    const initial = await runtime.showManagedWorktree(selector)
    const parentKey = lifecycleWorkspaceKey(parent.id, 'local')
    const rpc = new RpcDispatcher({ runtime, methods: WORKTREE_METHODS })
    const lateChild = await withRevalidatedWorkerScope(
      runtime,
      () => [parentKey],
      async () => {
        removal = rpc.dispatch({
          id: 'force-after-snapshot',
          authToken: 'test',
          method: 'worktree.rm',
          params: { worktree: selector, hostId: 'local', force: true, guardChildWorkers: true }
        })
        await new Promise<void>((resolve) => setImmediate(resolve))
        const late = addWorktree('late-child', parent)
        runtime.invalidateWorktreeScanCacheForRepo(repo.id)
        return late
      }
    )
    expect(initial.childWorktreeIds).not.toContain(lateChild.id)
    const reply = await removal
    expect(reply?.ok, JSON.stringify(reply?.ok === false ? reply.error : reply)).toBe(true)
    expect(reply).toMatchObject({
      ok: true,
      result: {
        removed: true,
        detachedChildWorktreeIds: expect.arrayContaining([child.id, lateChild.id])
      }
    })
    expect(existsSync(lateChild.path)).toBe(true)
    expect(existsSync(parent.path)).toBe(false)
  } finally {
    await removal
    runtime.stopOrchestrationFederationRelay()
    db.close()
  }
})
