// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Store } from '../../../../src/main/persistence/loading-store/store'
import type { OrcaRuntimeService } from '../../../../src/main/runtime/orca-runtime'
import { connectBackendFilesystemPorts } from '../../../../src/main/backend/backend-filesystem-port-test-harness'
import { createBackendCoreIpcForwarder } from '../../../../src/main/ipc/runtime-client/backend-core-ipc-forwarding'

const state = vi.hoisted(() => {
  const noop = () => {}
  const unsub = () => noop
  const running: { distros: string[] } = { distros: ['Other'] }
  const sent: [string, ...unknown[]][] = []
  const ipcHandles = new Map<string, (event: unknown, ...args: unknown[]) => unknown>()
  const runningListeners = new Set<(distro: string) => void>()
  const readyListeners = new Set<(incarnation: string) => void>()
  const stubWin = {
    isDestroyed: () => false,
    isVisible: () => true,
    isMinimized: () => false,
    webContents: {
      id: 10,
      isDestroyed: () => false,
      send: (ch: string, ...args: unknown[]) => {
        sent.push([ch, ...args])
        if (ch === 'preflight:wslDistroRunning') {
          runningListeners.forEach((l) => l(String(args[0])))
        }
      }
    }
  }
  return { noop, unsub, running, sent, ipcHandles, runningListeners, readyListeners, stubWin }
})

vi.mock('../../../../src/main/browser/hidden-helper-window', () => ({
  isHiddenHelperContents: () => false
}))
vi.mock('../../../../src/main/window/visibility/main-window-visibility', () => ({
  hasMainWindowBeenShown: () => true,
  isMainWindowVisible: () => true,
  onMainWindowBecameVisible: state.unsub,
  onMainWindowHidden: state.unsub
}))
vi.mock('electron', () => ({
  app: { on: state.noop, off: state.noop },
  BrowserWindow: { getAllWindows: () => [state.stubWin] },
  ipcMain: {
    handle: (ch: string, fn: (event: unknown, ...args: unknown[]) => unknown) =>
      state.ipcHandles.set(ch, fn),
    on: state.noop,
    removeHandler: (ch: string) => state.ipcHandles.delete(ch),
    removeAllListeners: state.noop
  },
  shell: {},
  webContents: { fromId: () => null }
}))
vi.mock('../../../../src/main/ipc/filesystem/watcher-process/parcel-watcher-process', () => ({
  disposeWatcherProcessAndWait: async () => {}
}))
vi.mock('../../../../src/main/wsl/execution/wsl-exe-process', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  runWslExe: async (args: string[]) =>
    args.includes('--running') ? state.running.distros.join('\n') : 'orca-qa\nOther'
}))
vi.mock('../../../../src/main/wsl/discovery/wsl-installation', () => ({
  peekWslInstallation: () => 'present',
  peekWslInstallationAndRefreshIfDue: () => 'present',
  readWslInstallation: async () => 'present'
}))
vi.mock('../../../../src/main/wsl/discovery/wsl-distro-registration-check', () => ({
  isWslDistroKnownUnregistered: async () => false
}))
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

const WSL_PATH = '\\\\wsl.localhost\\orca-qa\\home\\qa\\repo'
const REPO_ID = 'repo-wsl'
const WORKTREE_ID = `${REPO_ID}::${WSL_PATH}`
const repo = {
  id: REPO_ID,
  path: WSL_PATH,
  displayName: 'repo',
  badgeColor: '',
  addedAt: 1,
  executionHostId: 'local' as const
}
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Stub store covers repo lookup and settings for WSL refusal handlers.
const stubStore = {
  getRepos: () => [repo],
  getRepo: (id: string) => (id === REPO_ID ? repo : undefined),
  getProjects: () => [],
  getWorktrees: () => [],
  getAllWorktreeMeta: () => ({}),
  getFolderWorkspaces: () => [],
  getSettings: () => ({}),
  getProfileStorageDirectory: () => '/tmp/orca-wsl-reask-sc',
  onSettingsChanged: state.unsub,
  onStateWritten: state.unsub
} as unknown as Store

const realPlatform = process.platform
const flush = async (turns = 12): Promise<void> => {
  for (let i = 0; i < turns; i += 1) {
    await new Promise<void>((r) => setImmediate(r))
  }
}
const waitUntil = async (ready: () => boolean, maxTurns = 400): Promise<void> => {
  for (let i = 0; i < maxTurns && !ready(); i += 1) {
    await new Promise<void>((r) => setImmediate(r))
  }
}

async function loadMain() {
  vi.resetModules()
  await import('../../../../src/main/window/app-window-routing')
  return {
    actions: await import('../../../../src/main/ipc/runtime-client/backend-desktop-host-actions')
  }
}
type MainCopy = Awaited<ReturnType<typeof loadMain>>

async function startBackend(getMain: () => MainCopy) {
  vi.resetModules()
  const [hostM, fsM, wslM, catM, reask, recheck, deferred] = await Promise.all([
    import('../../../../src/main/backend/backend-core-ipc-host'),
    import('../../../../src/main/backend/backend-filesystem-ipc-registration'),
    import('../../../../src/main/backend/backend-wsl-reask'),
    import('../../../../src/main/backend/backend-catalog-ipc-registration'),
    import('../../../../src/main/ipc/preflight/wsl-renderer-reask-deferrals'),
    import('../../../../src/main/wsl/discovery/wsl-deferred-running-recheck'),
    import('../../../../src/main/wsl/discovery/wsl-distro-deferred-work')
  ])
  const pair = connectBackendFilesystemPorts({
    createHost: hostM.createBackendCoreIpcHost,
    registerHandlers: fsM.registerBackendFilesystemIpcHandlers,
    store: stubStore,
    setup: ({ registrar, hostSend, callHost }) => {
      const disposeWsl = wslM.installBackendWslReask({ registrar, hostSend, callHost })
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Base-ref and refusal handlers only read store and re-ask ports.
      const runtime = { setCatalogDesktopSink: state.noop } as unknown as OrcaRuntimeService
      const disposeCat = catM.registerBackendCatalogIpcHandlers({
        registrar,
        userDataPath: '/tmp/orca-wsl-reask-sc',
        runtime,
        store: stubStore,
        hostSend
      })
      return async () => {
        disposeWsl()
        await disposeCat()
        reask.resetRendererReasksForTests()
        recheck.disposeWslDeferredRunningRecheck()
      }
    },
    onHostAction: async (parsed) => {
      if (parsed.op !== 'send') {
        return getMain().actions.handleDesktopHostAction(parsed)
      }
      getMain().actions.routeBackendHostSend(parsed, {
        broadcastToWindows: (ch, args) => state.stubWin.webContents.send(ch, ...args),
        noteAiVaultScanProgress: state.noop,
        translatePRRefreshEvent: (ev) => ev
      })
      return null
    }
  })
  await pair.invoke('git:status', 10, [{ worktreePath: '/warm' }])
  await pair.invoke('repos:getBaseRefDefault', 10, [{ repoId: 'missing' }])
  return { ...pair, deferred }
}

async function setupHarness() {
  vi.spyOn(document, 'hasFocus').mockReturnValue(false)
  const main = await loadMain()
  let backend = await startBackend(() => main)
  let incarnation: string | null = 'inc-1'
  const forwarded: { inc: string | null; channel: string }[] = []
  const forwarder = createBackendCoreIpcForwarder(
    {
      callRuntimeControl: (method, params, signal) => {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Forwarder always passes `{ channel }` payload to callRuntimeControl.
        const channel = (params as { channel?: string }).channel ?? ''
        forwarded.push({ inc: incarnation, channel })
        if (!incarnation) {
          return Promise.reject(
            new Error('Orca backend disconnected. Try again after it reconnects.')
          )
        }
        return backend.mainRpc.call(method, params, signal)
      }
    },
    { trackSender: state.noop, getBackendIncarnation: () => incarnation }
  )
  forwarder.register()
  const mainFrame = {}
  const fakeEvent = {
    sender: {
      id: 10,
      mainFrame,
      isDestroyed: () => false,
      on: state.noop,
      once: state.noop,
      off: state.noop,
      removeListener: state.noop
    },
    senderFrame: mainFrame
  }
  const invoke = async (channel: string, ...args: unknown[]) => {
    try {
      return await state.ipcHandles.get(channel)!(fakeEvent, ...args)
    } catch (error) {
      throw new Error(
        `Error invoking remote method '${channel}': ${error instanceof Error ? `${error.name}: ${error.message}` : String(error)}`
      )
    }
  }
  vi.stubGlobal('api', {
    git: {
      status: (args: unknown) => invoke('git:status', args),
      cancelStatus: (args: unknown) => invoke('git:cancelStatus', args),
      setStatusUpstreamRefWatch: () => Promise.resolve(),
      upstreamStatus: () => Promise.resolve({ hasUpstream: false, ahead: 0, behind: 0 })
    },
    repos: { getBaseRefDefault: (args: unknown) => invoke('repos:getBaseRefDefault', args) },
    preflight: {
      onWslDistroRunning: (l: (d: string) => void) => (
        state.runningListeners.add(l),
        () => state.runningListeners.delete(l)
      )
    },
    agentStatus: {
      onBackendReady: (l: (inc: string) => void) => (
        state.readyListeners.add(l),
        () => state.readyListeners.delete(l)
      )
    },
    worktrees: { onChanged: () => state.noop, onGitStatusMetadataChanged: () => state.noop },
    ui: { onSystemResumed: () => state.noop }
  })
  const [storeM, refusalM, obsM, baseRefM] = await Promise.all([
    import('@/store/index'),
    import('@/components/right-sidebar/source-control/sync/wsl-status-refusals'),
    import('@/components/right-sidebar/source-control/sync/use-worktree-git-status-observation'),
    import('@/components/right-sidebar/source-control/sync/use-base-ref-default')
  ])
  refusalM.wslStatusRefusals.resetForTests()
  storeM.useAppStore.setState({
    ...storeM.useAppStore.getInitialState(),
    repos: [repo],
    activeRepoId: REPO_ID,
    activeWorktreeId: WORKTREE_ID,
    activeWorkspaceExecutionHostId: 'local',
    rightSidebarOpen: true,
    rightSidebarTab: 'source-control',
    worktreesByRepo: {
      [REPO_ID]: [
        {
          id: WORKTREE_ID,
          repoId: REPO_ID,
          path: WSL_PATH,
          head: '',
          branch: '',
          isBare: false,
          isMainWorktree: true,
          displayName: 'repo',
          hostId: 'local',
          comment: '',
          linkedIssue: null,
          linkedPR: null,
          linkedLinearIssue: null,
          isArchived: false,
          isUnread: false,
          isPinned: false,
          sortOrder: 0,
          lastActivityAt: 0
        }
      ]
    }
  })
  const killOnly = async () => {
    incarnation = null
    await backend.close()
  }
  const bootReplacement = async (nextInc = 'inc-2') => {
    backend = await startBackend(() => main)
    incarnation = nextInc
    await act(async () => {
      state.readyListeners.forEach((l) => l(nextInc))
      await flush()
    })
  }
  return {
    getBackend: () => backend,
    forwarded,
    useAppStore: storeM.useAppStore,
    useWorktreeGitStatusObservation: obsM.useWorktreeGitStatusObservation,
    useSourceControlBaseRefDefault: baseRefM.useSourceControlBaseRefDefault,
    killOnly,
    bootReplacement,
    restartBackend: async (nextInc = 'inc-2') => {
      await killOnly()
      await bootReplacement(nextInc)
    },
    dispose: async () => {
      forwarder.dispose()
      await backend.close()
    }
  }
}

beforeEach(() => {
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance']
  })
  vi.advanceTimersByTime(200_000)
  state.sent.length = 0
  state.running.distros = ['Other']
  state.ipcHandles.clear()
  state.runningListeners.clear()
  state.readyListeners.clear()
})

afterEach(() => {
  cleanup()
  Object.defineProperty(process, 'platform', { value: realPlatform, configurable: true })
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it('re-asks git:status on the replacement backend immediately while unfocused so the new backend arms its WSL watch and fills status', async () => {
  const h = await setupHarness()
  try {
    renderHook(() => h.useWorktreeGitStatusObservation(null))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000)
      await waitUntil(() => h.getBackend().deferred.hasWslDistroWorkDeferred(['renderer-reask:']))
      await flush()
    })
    expect(h.getBackend().deferred.hasWslDistroWorkDeferred(['renderer-reask:'])).toBe(true)

    await act(async () => {
      await vi.advanceTimersByTimeAsync(9_000)
      await flush()
    })
    await h.restartBackend('inc-2')
    await act(async () => {
      await waitUntil(() => h.getBackend().deferred.hasWslDistroWorkDeferred(['renderer-reask:']))
      await flush()
    })

    expect(
      h.forwarded.filter((call) => call.inc === 'inc-2' && call.channel === 'git:status')
    ).toHaveLength(1)
    expect(h.getBackend().deferred.hasWslDistroWorkDeferred(['renderer-reask:'])).toBe(true)

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000)
      state.running.distros = ['Other', 'orca-qa']
      await vi.advanceTimersByTimeAsync(30_000)
      await waitUntil(() => state.sent.some(([ch]) => ch === 'preflight:wslDistroRunning'))
      await flush()
    })
    expect(state.sent).toContainEqual(['preflight:wslDistroRunning', 'orca-qa'])

    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000)
      await waitUntil(
        () => (h.useAppStore.getState().gitStatusByWorktree[WORKTREE_ID]?.length ?? 0) > 0
      )
    })
    expect(h.useAppStore.getState().gitStatusByWorktree[WORKTREE_ID]?.map((e) => e.path)).toEqual([
      'beta.txt'
    ])
  } finally {
    await h.dispose()
  }
})

it('re-asks git:status and repos:getBaseRefDefault when the initial read fails with backend_unavailable before any refusal is recorded', async () => {
  const h = await setupHarness()
  try {
    await h.killOnly()
    renderHook(() => h.useWorktreeGitStatusObservation(null))
    const baseRef = renderHook(() =>
      h.useSourceControlBaseRefDefault({
        activeRepoConnectionId: null,
        activeRepoExecutionHostId: 'local',
        activeRepoId: REPO_ID,
        isBranchVisible: true,
        isFolder: false
      })
    )
    await act(async () => {
      await waitUntil(
        () =>
          h.forwarded.some((c) => c.inc === null && c.channel === 'git:status') &&
          h.forwarded.some((c) => c.inc === null && c.channel === 'repos:getBaseRefDefault')
      )
      await flush()
    })

    await h.bootReplacement('inc-2')
    await act(async () => {
      await waitUntil(() => h.getBackend().deferred.hasWslDistroWorkDeferred(['renderer-reask:']))
      await flush()
    })
    expect(
      h.forwarded.filter((call) => call.inc === 'inc-2' && call.channel === 'git:status')
    ).toHaveLength(1)
    expect(
      h.forwarded.filter(
        (call) => call.inc === 'inc-2' && call.channel === 'repos:getBaseRefDefault'
      )
    ).toHaveLength(1)
    expect(h.getBackend().deferred.hasWslDistroWorkDeferred(['renderer-reask:'])).toBe(true)

    await act(async () => {
      state.running.distros = ['Other', 'orca-qa']
      await vi.advanceTimersByTimeAsync(30_000)
      await waitUntil(() => baseRef.result.current === 'main')
      await flush()
    })
    expect(state.sent).toContainEqual(['preflight:wslDistroRunning', 'orca-qa'])
    expect(baseRef.result.current).toBe('main')
  } finally {
    await h.dispose()
  }
})
