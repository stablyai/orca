import { existsSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { composeWorktreeId } from '../../../src/shared/worktree/id'
import { hostWorktreeTarget } from '../../../src/shared/worktree/host-qualified-identity'
import { symlinkDirectorySync } from '../../../src/main/persistence/persistence-test-harness'
import type { OrcaRuntimeService } from '../../../src/main/runtime/orca-runtime'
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

function forceRemoval(runtime: OrcaRuntimeService, id: string) {
  const rpc = new RpcDispatcher({ runtime, methods: WORKTREE_METHODS })
  return rpc.dispatch({
    id: 'force-checkout',
    authToken: 'test',
    method: 'worktree.rm',
    params: { worktree: `id:${id}`, hostId: 'local', force: true, guardChildWorkers: true }
  })
}

function waitForRemovalPin(runtime: OrcaRuntimeService) {
  const pinned = Promise.withResolvers<void>()
  const resolve = runtime.resolveWorktreeRemovalTarget.bind(runtime)
  vi.spyOn(runtime, 'resolveWorktreeRemovalTarget').mockImplementationOnce(async (...args) => {
    const target = await resolve(...args)
    pinned.resolve()
    return target
  })
  return async (removal: ReturnType<typeof forceRemoval>) => {
    await Promise.race([
      pinned.promise,
      removal.then((reply) => {
        throw new Error(`Removal finished before pinning the checkout: ${JSON.stringify(reply)}`)
      })
    ])
  }
}

async function expectRemoved(runtime: OrcaRuntimeService, id: string) {
  const reply = await forceRemoval(runtime, id)
  expect(reply.ok, JSON.stringify(reply)).toBe(true)
  expect(reply).toMatchObject({ result: { removed: true } })
}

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
    const waitForPin = waitForRemovalPin(runtime)
    const lateChild = await withRevalidatedWorkerScope(
      runtime,
      () => [parentKey],
      async () => {
        removal = forceRemoval(runtime, parent.id)
        await waitForPin(removal)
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

it.each(['trailing slash', 'Unicode normalization', 'symlinked parent'] as const)(
  'removes the canonical checkout for a %s',
  async (spelling) => {
    const { repo, store, addWorktree } = await initRemovalRepo()
    const checkout = addWorktree('café-worker')
    let alias = checkout.path
    switch (spelling) {
      case 'trailing slash':
        alias += '/'
        break
      case 'Unicode normalization':
        alias = checkout.path.normalize('NFD')
        break
      case 'symlinked parent': {
        const parentAlias = join(dirname(checkout.path), 'checkout-parent-link')
        symlinkDirectorySync(dirname(checkout.path), parentAlias)
        alias = join(parentAlias, basename(checkout.path))
        break
      }
    }
    expect(alias).not.toBe(checkout.path)
    await expectRemoved(makeRemovalRuntime(store), composeWorktreeId(repo.id, alias))
    expect(existsSync(checkout.path)).toBe(false)
    expect(store.getWorktreeMeta(checkout.id)).toBeUndefined()
  }
)

it('removes a case-only alias on a case-insensitive volume', async (context) => {
  const { repo, store, addWorktree } = await initRemovalRepo()
  const checkout = addWorktree('case-worker')
  const alias = join(dirname(checkout.path), 'CASE-WORKER')
  if (!existsSync(alias)) {
    context.skip()
    return
  }
  await expectRemoved(makeRemovalRuntime(store), composeWorktreeId(repo.id, alias))
  expect(existsSync(checkout.path)).toBe(false)
})

it.each(['metadata', 'Git admin identity'] as const)(
  'refuses an alias after the checkout changes its %s while removal waits',
  async (identity) => {
    const { git, store, addWorktree } = await initRemovalRepo()
    const checkout = addWorktree('original')
    const runtime = makeRemovalRuntime(store)
    const key = lifecycleWorkspaceKey(checkout.id, 'local')
    const waitForPin = waitForRemovalPin(runtime)
    let removal: ReturnType<typeof forceRemoval> | undefined
    try {
      await withRevalidatedWorkerScope(
        runtime,
        () => [key],
        async () => {
          removal = forceRemoval(runtime, `${checkout.id}/`)
          await waitForPin(removal)
          if (identity === 'metadata') {
            store.setWorktreeMeta(hostWorktreeTarget({ id: checkout.id, hostId: 'local' }), {
              instanceId: 'replacement'
            })
          } else {
            git('worktree', 'move', checkout.path, join(dirname(checkout.path), 'moved'))
            git('worktree', 'add', '-qb', 'replacement', checkout.path)
          }
          await writeFile(join(checkout.path, 'replacement.txt'), 'keep this checkout')
        }
      )
      const reply = await removal
      expect(reply, JSON.stringify(reply)).toMatchObject({
        ok: false,
        error: {
          message: expect.stringContaining(
            identity === 'metadata' ? 'The workspace changed' : 'A different checkout is now at'
          )
        }
      })
      expect(existsSync(join(checkout.path, 'replacement.txt'))).toBe(true)
    } finally {
      await removal
    }
  }
)
