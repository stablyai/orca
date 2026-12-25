// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Store } from '../../../../src/main/persistence/loading-store/store'
import type * as WslDeferredRunningRecheck from '../../../../src/main/wsl/discovery/wsl-deferred-running-recheck'
import { connectBackendFilesystemPorts } from '../../../../src/main/backend/backend-filesystem-port-test-harness'
import { createBackendCoreIpcForwarder } from '../../../../src/main/ipc/runtime-client/backend-core-ipc-forwarding'
import { useSourceControlBaseRefDefault } from '@/components/right-sidebar/source-control/sync/use-base-ref-default'
import { useWorktreeGitStatusObservation } from '@/components/right-sidebar/source-control/sync/use-worktree-git-status-observation'
import { wslStatusRefusals } from '@/components/right-sidebar/source-control/sync/wsl-status-refusals'
import { watchRefusedWslRead } from '@/runtime/hosts/wsl/wsl-refused-read-watch'
import { useAppStore } from '@/store/index'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'

const s = vi.hoisted(() => {
  const sent: [string, ...unknown[]][] = []
  const listeners = new Set<() => void>()
  return {
    noop: () => {},
    unsub: () => () => {},
    distros: ['Other'],
    sent,
    ipc: new Map<string, (e: unknown, ...a: unknown[]) => unknown>(),
    onRun: new Set<(d: string) => void>(),
    onReady: new Set<(i: string) => void>(),
    listeners,
    notify: () => listeners.forEach((l) => l())
  }
})

vi.mock('electron', () => ({
  ipcMain: {
    handle: (c: string, fn: (e: unknown, ...a: unknown[]) => unknown) => s.ipc.set(c, fn),
    on: s.noop,
    removeHandler: (c: string) => s.ipc.delete(c),
    removeAllListeners: s.noop
  }
}))
vi.mock('../../../../src/main/ipc/filesystem/watcher-process/parcel-watcher-process', () => ({
  disposeWatcherProcessAndWait: async () => {}
}))
vi.mock('../../../../src/main/wsl/execution/wsl-exe-process', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  runWslExe: async (a: string[]) =>
    a.includes('--running') ? s.distros.join('\n') : 'orca-qa\nOther'
}))
vi.mock('../../../../src/main/wsl/discovery/wsl-installation', () => ({
  peekWslInstallation: () => 'present',
  peekWslInstallationAndRefreshIfDue: () => 'present',
  readWslInstallation: async () => 'present'
}))
vi.mock('../../../../src/main/wsl/discovery/wsl-distro-registration-check', () => ({
  isWslDistroKnownUnregistered: async () => false
}))
vi.mock('../../../../src/main/wsl/discovery/wsl-deferred-running-recheck', async (orig) => {
  const mod = await orig<typeof WslDeferredRunningRecheck>()
  return {
    ...mod,
    armWslDeferredRunningRecheck: (
      ...args: Parameters<typeof mod.armWslDeferredRunningRecheck>
    ) => {
      mod.armWslDeferredRunningRecheck(...args)
      s.notify()
    }
  }
})
vi.mock('../../../../src/main/ipc/worktrees/removal/registered-worktree-roots-cache', () => ({
  resolveRegisteredWorktreePath: async (p: string) => p
}))
vi.mock('../../../../src/main/git/source-control/status/status-read', () => ({
  getStatus: async () => ({
    entries: [{ path: 'beta.txt', status: 'modified', area: 'unstaged' }],
    conflictOperation: 'unknown',
    head: 'abc123',
    branch: 'main'
  })
}))
vi.mock('../../../../src/main/git/refs/resolution/repo-default-base-ref', () => ({
  getDefaultBaseRefAsync: async () => 'main'
}))
vi.mock('../../../../src/main/git/remotes/repo-remote-queries', () => ({
  getRemoteCount: async () => 0
}))

const WSL = '\\\\wsl.localhost\\orca-qa\\home\\qa\\repo'
const REPO = 'repo-wsl'
const WT = `${REPO}::${WSL}`
const repo = {
  id: REPO,
  path: WSL,
  displayName: 'repo',
  badgeColor: '',
  addedAt: 1,
  executionHostId: 'local' as const
}
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Stub store covers repo lookup for WSL refusal handlers.
const stubStore = {
  getRepos: () => [repo],
  getRepo: (id: string) => (id === REPO ? repo : undefined)
} as unknown as Store
const realPlatform = process.platform
let activeDispose: (() => Promise<void>) | null = null
const sub =
  <T>(set: Set<T>) =>
  (l: T) => (set.add(l), () => set.delete(l))
const waitFor = (ready: () => boolean): Promise<void> =>
  ready()
    ? Promise.resolve()
    : new Promise<void>((resolve) => {
        const check = () => {
          if (ready()) {
            s.listeners.delete(check)
            resolve()
          }
        }
        s.listeners.add(check)
      })
const nextTick = () => new Promise<void>((resolve) => setImmediate(resolve))

async function startBackend() {
  vi.resetModules()
  const [hostM, fsM, wslM, baseRefM, reask, deferred] = await Promise.all([
    import('../../../../src/main/backend/backend-core-ipc-host'),
    import('../../../../src/main/backend/backend-filesystem-ipc-registration'),
    import('../../../../src/main/backend/backend-wsl-reask'),
    import('../../../../src/main/ipc/repos/base-ref-query-handlers'),
    import('../../../../src/main/ipc/preflight/wsl-renderer-reask-deferrals'),
    import('../../../../src/main/wsl/discovery/wsl-distro-deferred-work')
  ])
  const pair = connectBackendFilesystemPorts({
    createHost: hostM.createBackendCoreIpcHost,
    registerHandlers: fsM.registerBackendFilesystemIpcHandlers,
    store: stubStore,
    setup: (ctx) => {
      const disposeWsl = wslM.installBackendWslReask(ctx)
      baseRefM.registerBaseRefQueryHandlers(
        stubStore,
        ctx.registrar,
        reask.broadcastWhenWslDistroRunning
      )
      return () => (disposeWsl(), reask.resetRendererReasksForTests())
    },
    onHostAction: async (p) => {
      if (p.op === 'shownVisibleWindow') {
        return true
      }
      if (p.op === 'send' && p.channel === 'preflight:wslDistroRunning') {
        s.sent.push([p.channel, ...p.args])
        s.onRun.forEach((l) => l(String(p.args[0])))
        s.notify()
      }
      return null
    }
  })
  await pair.invoke('git:status', 10, [{ worktreePath: '/warm' }])
  return { ...pair, deferred }
}

async function setup() {
  vi.spyOn(document, 'hasFocus').mockReturnValue(false)
  let backend = await startBackend()
  let inc: string | null = 'inc-1'
  const forwarded: { inc: string | null; ch: string }[] = []
  const forwarder = createBackendCoreIpcForwarder(
    {
      callRuntimeControl: (method, params, signal) => {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Forwarder passes `{ channel }` to callRuntimeControl.
        forwarded.push({ inc, ch: (params as { channel?: string }).channel ?? '' })
        return inc
          ? backend.mainRpc.call(method, params, signal)
          : Promise.reject(new Error('Orca backend disconnected. Try again after it reconnects.'))
      }
    },
    { trackSender: s.noop, getBackendIncarnation: () => inc }
  )
  forwarder.register()
  const frame = {}
  const sender = {
    id: 10,
    mainFrame: frame,
    isDestroyed: () => false,
    on: s.noop,
    once: s.noop,
    off: s.noop,
    removeListener: s.noop
  }
  let pendingInvokes = 0
  const invoke = (ch: string, ...a: unknown[]) => {
    pendingInvokes += 1
    return Promise.resolve(s.ipc.get(ch)!({ sender, senderFrame: frame }, ...a))
      .catch((e: unknown) => {
        throw new Error(`Error invoking remote method '${ch}': ${String(e)}`)
      })
      .finally(() => {
        pendingInvokes -= 1
        s.notify()
      })
  }
  vi.stubGlobal('api', {
    git: {
      status: (a: unknown) => invoke('git:status', a),
      cancelStatus: (a: unknown) => invoke('git:cancelStatus', a),
      setStatusUpstreamRefWatch: async () => {},
      upstreamStatus: async () => ({ hasUpstream: false, ahead: 0, behind: 0 })
    },
    repos: { getBaseRefDefault: (a: unknown) => invoke('repos:getBaseRefDefault', a) },
    preflight: { onWslDistroRunning: sub(s.onRun) },
    agentStatus: { onBackendReady: sub(s.onReady) },
    worktrees: { onChanged: s.unsub, onGitStatusMetadataChanged: s.unsub },
    ui: { onSystemResumed: s.unsub }
  })
  wslStatusRefusals.resetForTests()
  useAppStore.setState({
    ...useAppStore.getInitialState(),
    repos: [repo],
    activeRepoId: REPO,
    activeWorktreeId: WT,
    activeWorkspaceExecutionHostId: 'local',
    rightSidebarOpen: true,
    rightSidebarTab: 'source-control',
    worktreesByRepo: {
      [REPO]: [makeWorktree({ id: WT, repoId: REPO, path: WSL, hostId: 'local' })]
    }
  })
  const unsubStore = useAppStore.subscribe(s.notify)
  activeDispose = async () => (unsubStore(), forwarder.dispose(), await backend.close())
  const hasWatch = () => backend.deferred.hasWslDistroWorkDeferred(['renderer-reask:'])
  const waitSettled = async () => {
    await waitFor(() => pendingInvokes === 0 && hasWatch())
    await nextTick()
  }
  return {
    hasWatch,
    pending: () => pendingInvokes,
    waitSettled,
    count: (i: string | null, ch: string) =>
      forwarded.filter((c) => c.inc === i && c.ch === ch).length,
    kill: async () => ((inc = null), await backend.close()),
    boot: async (next = 'inc-2') => {
      backend = await startBackend()
      inc = next
      await act(async () => {
        const before = forwarded.length
        s.onReady.forEach((l) => l(next))
        await nextTick()
        if (forwarded.length > before) {
          await waitSettled()
        }
      })
    }
  }
}

beforeEach(() => {
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance']
  })
  vi.advanceTimersByTime(200_000)
  s.sent.length = 0
  s.distros = ['Other']
  s.ipc.clear()
  s.onRun.clear()
  s.onReady.clear()
  s.listeners.clear()
})

afterEach(async () => {
  cleanup()
  await activeDispose?.()
  activeDispose = null
  s.listeners.clear()
  Object.defineProperty(process, 'platform', { value: realPlatform, configurable: true })
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it('re-asks git:status immediately on unfocused backend restart to arm WSL watch and fill status', async () => {
  const h = await setup()
  renderHook(() => useWorktreeGitStatusObservation(null))
  await act(async () => {
    await h.waitSettled()
    await vi.advanceTimersByTimeAsync(10_000)
  })
  await h.kill()
  await h.boot('inc-2')
  expect([h.count('inc-2', 'git:status'), h.hasWatch()]).toEqual([1, true])
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2_000)
    s.distros = ['Other', 'orca-qa']
    await vi.advanceTimersByTimeAsync(30_000)
    await waitFor(() => s.sent.some(([ch]) => ch === 'preflight:wslDistroRunning'))
    await vi.advanceTimersByTimeAsync(30_000)
    await waitFor(() => (useAppStore.getState().gitStatusByWorktree[WT]?.length ?? 0) > 0)
  })
  expect(s.sent).toContainEqual(['preflight:wslDistroRunning', 'orca-qa'])
  expect(useAppStore.getState().gitStatusByWorktree[WT]?.map((e) => e.path)).toEqual(['beta.txt'])
})

it('re-asks git:status and repos:getBaseRefDefault after initial backend_unavailable', async () => {
  const h = await setup()
  await h.kill()
  renderHook(() => useWorktreeGitStatusObservation(null))
  const baseRef = renderHook(() =>
    useSourceControlBaseRefDefault({
      activeRepoConnectionId: null,
      activeRepoExecutionHostId: 'local',
      activeRepoId: REPO,
      isBranchVisible: true,
      isFolder: false
    })
  )
  await act(async () => {
    await waitFor(
      () =>
        h.count(null, 'git:status') > 0 &&
        h.count(null, 'repos:getBaseRefDefault') > 0 &&
        h.pending() === 0
    )
    await nextTick()
  })
  await h.boot('inc-2')
  expect([
    h.count('inc-2', 'git:status'),
    h.count('inc-2', 'repos:getBaseRefDefault'),
    h.hasWatch()
  ]).toEqual([1, 1, true])
  await act(async () => {
    s.distros = ['Other', 'orca-qa']
    await vi.advanceTimersByTimeAsync(30_000)
    await waitFor(
      () =>
        s.sent.some(([ch]) => ch === 'preflight:wslDistroRunning') &&
        h.count('inc-2', 'repos:getBaseRefDefault') >= 2 &&
        h.pending() === 0
    )
    await nextTick()
  })
  expect(s.sent).toContainEqual(['preflight:wslDistroRunning', 'orca-qa'])
  expect(baseRef.result.current).toBe('main')
})

it('keeps a refused paired host quiet when a focus re-check fails with backend_unavailable', async () => {
  const seen: unknown[] = []
  const reads = [
    () => Promise.resolve({ refusedWslDistro: 'orca-qa' }),
    () => Promise.reject(new Error('backend_unavailable: disconnected')),
    () => Promise.resolve({ value: 'ok' })
  ]
  const stop = watchRefusedWslRead<{ refusedWslDistro?: string; value?: string }>({
    hostId: 'runtime:paired-host',
    read: () => reads.shift()!(),
    refusedDistro: (r) => r.refusedWslDistro,
    onResult: (r) => seen.push(r),
    onError: (e) => seen.push(e)
  })
  const focus = async () => (window.dispatchEvent(new Event('focus')), await nextTick())
  await nextTick()
  await focus()
  expect(seen).toEqual([{ refusedWslDistro: 'orca-qa' }])
  await focus()
  expect(seen).toEqual([{ refusedWslDistro: 'orca-qa' }, { value: 'ok' }])
  stop()
})
