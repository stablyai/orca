import { existsSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { composeWorktreeId } from '../../../src/shared/worktree/id'
import { hostWorktreeTarget } from '../../../src/shared/worktree/host-qualified-identity'
import { makeRepo } from '../../../src/main/persistence/persistence-test-harness'
import { OrcaRuntimeService } from '../../../src/main/runtime/orca-runtime'
import { removeTree } from '../../../src/shared/file-write/windows-transient-lock-removal'
import { translateWslOutputPath } from '../../../src/main/git/command-runner/host-routing/wsl-path-translation'
import { settleWslAutomountRoot } from '../../../src/main/wsl/filesystem/wsl-automount-root'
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

function forceRemoval(runtime: OrcaRuntimeService, target: string, selectorKind = 'id') {
  const rpc = new RpcDispatcher({ runtime, methods: WORKTREE_METHODS })
  return rpc.dispatch({
    id: 'force-checkout',
    authToken: 'test',
    method: 'worktree.rm',
    params: {
      worktree: `${selectorKind}:${target}`,
      hostId: 'local',
      force: true,
      guardChildWorkers: true
    }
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

// Linux filesystems can hold both Unicode spellings as distinct checkouts.
it.runIf(process.platform === 'linux')(
  'refuses ambiguous equivalent IDs even when the requested spelling has stale metadata',
  async () => {
    const { repo, store, addWorktree } = await initRemovalRepo()
    const composed = addWorktree('café')
    const decomposed = addWorktree('café'.normalize('NFD'))
    const alias = composeWorktreeId(repo.id, `${composed.path}/`)
    store.setWorktreeMeta(hostWorktreeTarget({ id: alias, hostId: 'local' }), {
      instanceId: 'stale-spelling'
    })
    const rpc = new RpcDispatcher({ runtime: makeRemovalRuntime(store), methods: WORKTREE_METHODS })
    await expect(
      rpc.dispatch({
        id: 'ambiguous-removal',
        authToken: 'test',
        method: 'worktree.rm',
        params: { worktree: `id:${alias}`, force: true, waitForBackgroundRemoval: true }
      })
    ).resolves.toMatchObject({ ok: false, error: { code: 'selector_ambiguous' } })
    expect(existsSync(composed.path)).toBe(true)
    expect(existsSync(decomposed.path)).toBe(true)
  }
)

it.each(['id', 'path'])(
  'includes a child created while host-pinned %s removal waits for the checkout',
  async (selectorKind) => {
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
          removal = forceRemoval(
            runtime,
            selectorKind === 'id' ? parent.id : parent.path,
            selectorKind
          )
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
  }
)

it.each([
  ['trailing slash', (path: string) => `${path}/`],
  ['Unicode normalization', (path: string) => path.normalize('NFD')]
])('removes the canonical checkout for %s', async (_, aliasFor) => {
  const { repo, store, addWorktree } = await initRemovalRepo()
  const checkout = addWorktree('café-worker')
  const alias = aliasFor(checkout.path)
  expect(alias).not.toBe(checkout.path)
  await expectRemoved(makeRemovalRuntime(store), composeWorktreeId(repo.id, alias))
  expect(existsSync(checkout.path)).toBe(false)
  expect(store.getWorktreeMeta(checkout.id)).toBeUndefined()
})

it.skipIf(process.platform === 'win32')(
  'removes a worktree whose name ends in whitespace without matching its neighbor',
  async () => {
    const { repo, git, store, addWorktree } = await initRemovalRepo()
    const neighbor = addWorktree('worker')
    const path = `${neighbor.path} `
    git('worktree', 'add', '-qb', 'worker-space', path)
    const id = composeWorktreeId(repo.id, path)
    await expectRemoved(makeRemovalRuntime(store), id)
    expect(existsSync(path)).toBe(false)
    expect(existsSync(neighbor.path)).toBe(true)
  }
)

it('uses the catalog spelling for drives under a custom WSL automount root', async () => {
  const { store } = await initRemovalRepo()
  const distro = 'Ubuntu-Removal-CustomRoot'
  await settleWslAutomountRoot(distro, { read: async () => '/drives/' })
  const repo = makeRepo({ id: 'wsl', path: 'C:\\repo', connectionId: 'fixture' })
  store.addRepo(repo)
  const path = translateWslOutputPath('/drives/c/Work/Feature', repo.path, { wslDistro: distro })
  class WslCatalogRuntime extends OrcaRuntimeService {
    protected override async listRepoWorktreesForResolution() {
      return {
        ok: true as const,
        worktrees: [
          {
            path,
            head: 'a'.repeat(40),
            branch: 'refs/heads/feature',
            isMainWorktree: false,
            isBare: false
          }
        ]
      }
    }
  }
  const runtime = new WslCatalogRuntime(store)
  const selector = `id:${composeWorktreeId(repo.id, 'c:/work/feature/')}`
  const selected = await runtime.showManagedWorktree(selector, 'ssh:fixture')
  expect(selected.path).toBe('C:\\Work\\Feature')
  await expect(
    runtime.resolveWorktreeRemovalTarget(selector, 'ssh:fixture', () => {})
  ).resolves.toMatchObject({ id: selected.id, path: selected.path })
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
