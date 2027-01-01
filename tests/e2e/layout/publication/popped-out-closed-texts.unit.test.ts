// Another client closes tabs with unsaved text: main's frames and two windows' frame syncs, joined as in the app.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import {
  getDefaultPersistedState,
  getDefaultWorkspaceSession
} from '#shared/orca-profiles/constants'
import { MAIN_WINDOW_KEY, workspaceIdentityOf } from '#shared/window-ownership/window-claims'
import type { WorkspaceShare } from '#shared/window-ownership/window-group-claims'
import type { WorkspaceLayoutChangeFrame } from '#shared/workspace-layout/published-layout/workspace-layout-stream-frames'
import {
  pendingHandovers,
  forgetTextsHadOf
} from '@/runtime/workspace-layout/server/stored-texts-known-here'
import {
  createPureClientFreezeController,
  installPureClientOverlaySavers
} from '@/runtime/workspace-layout/server/pure-client-freeze-controller'
import { createServerStreamReconciler } from '@/runtime/workspace-layout/server/server-layout-stream-policy'
import { flushPureClientDesktopOverlays } from '@/runtime/workspace-layout/server/pure-client-overlay-flush'
import {
  setPureClientPartitionFrozen,
  listFrozenPureClientEnvironments
} from '@/runtime/web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import { newOverlayEntry } from '../../../../src/main/runtime/workspace-layout/remote-server-desktop-overlay-parse'
import { applyOverlayPatchToEntry } from '../../../../src/main/runtime/workspace-layout/remote-server-desktop-overlay-mutate'
import {
  pureClientDraftTabKey,
  type PureClientDesktopOverlayPatch
} from '#shared/workspace-session/pure-client-desktop-overlay'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import { Store } from '../../../../src/main/persistence/loading-store/store'
import { WorkspaceLayoutStream } from '../../../../src/main/runtime/terminal/surface/workspace-layout-stream'
import { RemoteServerLayoutCache } from '../../../../src/main/runtime/workspace-layout/remote-server-layout-cache'
import { applyRemoteDesktopOverlayPatch } from '../../../../src/main/runtime/workspace-layout/remote-server-overlay-drafts'
import { RemoteServerPureClientPartitions } from '../../../../src/main/runtime/workspace-layout/remote-server-pure-client-partitions'
import { RemoteServerWindowFanout } from '../../../../src/main/runtime/workspace-layout/remote-server-window-fanout'
import { strandedDraftWorkspace } from '@/lib/editor/unsaved-files/stranded-draft-workspace'
import { setWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import { createDrawnFilesElsewhere } from '@/runtime/workspace-layout/frames/drawn-files-elsewhere'
import { LOCAL_LAYOUT_FRAMES } from '@/runtime/workspace-layout/frames/layout-frame-stream'
import { openWorkspaceLayoutFrameSync } from '@/runtime/workspace-layout/frames/workspace-layout-frame-sync'
import { noteFilesGivenAway, takeBackGivenFiles } from '@/runtime/window-ownership/files-given-away'
import { trackAwaitedServerFrames } from '@/runtime/workspace-layout/server/awaited-server-frames'
import { createServerLayoutFrameTranslator } from '@/runtime/workspace-layout/server/server-layout-frame-ids'
import {
  runtimeEnvironment,
  runtimeStatusEntry
} from '@/runtime/workspace-layout/server/testing/server-layout-frames.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import type { AppState } from '@/store/types'
import { createTestStore } from '@/store/testing/app-store-test-fixture'

vi.mock('@/runtime/workspace-layout/frames/runtime-layout-client', () => ({
  subscribeRuntimeLayout: () => ({ close() {} })
}))

const WS = 'repo::/ws'
const POP_OUT = 'pop-out'
const ENV = 'env-popped-out'
const SHARES: Record<string, WorkspaceShare> = {
  [MAIN_WINDOW_KEY]: { kind: 'groups', groupIds: new Set(['g1']) },
  [POP_OUT]: { kind: 'groups', groupIds: new Set(['g2']) }
}
/** File names by group. */
type Files = { g1: string[]; g2: string[] }

let profileDir: string

const fileOf = (name: string) => ({
  filePath: `/ws/${name}`,
  relativePath: name,
  worktreeId: WS,
  language: 'plaintext'
})
const tabsOf = (files: Files) =>
  (['g1', 'g2'] as const).flatMap((groupId) =>
    files[groupId].map((name) => ({
      // A moved tab keeps its id; a second view of the file has its own.
      id: groupId === 'g1' && files.g2.includes(name) ? `second-${name}` : name,
      groupId,
      name
    }))
  )
const namesOf = (files: Files) => [...new Set([...files.g1, ...files.g2])]

function openWindow(windowKey: string, hostId: ExecutionHostId) {
  const store = createTestStore()
  store.setState({
    repos: [
      {
        id: 'repo',
        path: '/ws',
        displayName: 'r',
        badgeColor: '#000',
        addedAt: 1,
        executionHostId: hostId
      }
    ],
    worktreesByRepo: { repo: [makeWorktree({ id: WS, repoId: 'repo', path: '/ws', hostId })] },
    ...(hostId === 'local'
      ? {}
      : {
          runtimeEnvironments: [runtimeEnvironment(ENV, 'r1', 1)],
          runtimeEnvironmentCatalogHydrated: true,
          runtimeStatusByEnvironmentId: new Map([[ENV, runtimeStatusEntry('r1', true)]])
        }),
    workspaceSessionReady: true,
    hydrationSucceeded: true
  })
  const beThisWindow = (): void => {
    const windowKind = windowKey === MAIN_WINDOW_KEY ? 'main' : 'tab'
    vi.stubGlobal('window', { ...window, api: { ownership: { windowKey, windowKind } } })
  }
  beThisWindow()
  const server =
    hostId === 'local'
      ? null
      : createServerLayoutFrameTranslator(ENV, Date.now, () => new Set<string>())
  const awaited =
    server &&
    trackAwaitedServerFrames(
      ENV,
      () => true,
      () => true
    )
  onTestFinished(() => awaited?.close())
  const next = { draws: true, writeFails: false }
  const frameStore = {
    ...store,
    setState: (patch: Partial<AppState>) => {
      if (next.writeFails) {
        next.writeFails = false
        throw new Error('write failed')
      }
      store.setState(patch)
    }
  }
  const sync = openWorkspaceLayoutFrameSync(frameStore, {
    ...LOCAL_LAYOUT_FRAMES,
    ...(server
      ? { subscribeParams: { environmentId: ENV }, arrivingFiles: server.arrivingFiles }
      : {}),
    onFlushed: (keys) => {
      server?.markHydrated(keys)
      awaited?.noteDrawn(keys)
    },
    draws: () => () => next.draws
  })
  onTestFinished(() => sync.close())
  sync.start()
  const waiting: WorkspaceLayoutChangeFrame[] = []
  return {
    sync,
    next,
    waiting,
    beThisWindow,
    draw: async () => {
      beThisWindow()
      waiting.splice(0).forEach((frame) => sync.receive(server?.translate(frame) ?? frame))
      await Promise.resolve()
    },
    texts: () => Object.values(store.getState().editorDrafts),
    /** Texts this window opens again in a tab of its own. */
    reopened: () => {
      beThisWindow()
      const state = store.getState()
      // The same text read from the saved session is the owner's to reopen.
      for (const draft of windowKey === POP_OUT ? (state.strandedEditorDrafts[WS] ?? []) : []) {
        expect(strandedDraftWorkspace(state, WS, { ...draft })).toBe('wait')
      }
      return (state.strandedEditorDrafts[WS] ?? [])
        .filter((draft) => strandedDraftWorkspace(state, WS, draft) !== 'wait')
        .map((draft) => draft.dirtyDraftContent)
    }
  }
}

function openWindows(hostId: ExecutionHostId) {
  setWindowOwnershipSnapshot(
    {
      claims: [
        {
          windowKey: POP_OUT,
          claims: [{ kind: 'group', hostId, workspaceKey: WS, groupId: 'g2' }]
        }
      ],
      ownerByWorkspace: {},
      splitByWorkspace: {
        [workspaceIdentityOf(hostId, WS)]: [{ windowKey: POP_OUT, tabIds: ['a.txt', 'p.txt'] }]
      }
    },
    { hydrated: true }
  )
  const main = openWindow(MAIN_WINDOW_KEY, hostId)
  const popOut = openWindow(POP_OUT, hostId)
  return {
    main,
    popOut,
    drawBoth: async () => {
      await main.draw()
      await popOut.draw()
    }
  }
}

const session = (files: Files): WorkspaceSessionState => ({
  ...getDefaultWorkspaceSession(),
  openFilesByWorktree: {
    [WS]: namesOf(files).map((name) => ({
      ...fileOf(name),
      ...(name === 'a.txt' ? { dirtyDraftContent: 'typed' } : {})
    }))
  },
  unifiedTabs: {
    [WS]: tabsOf(files).map(({ id, groupId, name }, sortOrder) => ({
      id,
      groupId,
      entityId: `/ws/${name}`,
      worktreeId: WS,
      contentType: 'editor',
      label: name,
      customLabel: null,
      color: null,
      sortOrder,
      createdAt: 1
    }))
  },
  tabGroups: {
    [WS]: (['g1', 'g2'] as const).map((id) => {
      const tabOrder = tabsOf(files).flatMap((tab) => (tab.groupId === id ? [tab.id] : []))
      return { id, worktreeId: WS, activeTabId: tabOrder[0]!, tabOrder }
    })
  },
  tabGroupLayouts: {
    [WS]: {
      type: 'split',
      direction: 'horizontal',
      first: { type: 'leaf', groupId: 'g1' },
      second: { type: 'leaf', groupId: 'g2' }
    }
  }
})

/** Both windows on this computer's main. */
async function showLocally(files: Files) {
  const state = getDefaultPersistedState(profileDir)
  state.workspaceSession = session(files)
  const authority = { readSerializedState: () => undefined, writeSerializedState: () => {} }
  const store = new Store({
    dataFile: join(profileDir, 'orca-state.json'),
    profileStateAuthority: authority,
    initialAuthorityState: { authority, takeParsedState: () => state },
    skipLayoutOwnerLoadRepairs: true
  })
  onTestFinished(() => store.freezeWritesAsync())
  const stream = new WorkspaceLayoutStream({
    store: () => store,
    homeHostId: () => LOCAL_EXECUTION_HOST_ID,
    liveTitle: () => null
  })
  const windows = openWindows('local')
  for (const [windowKey, { waiting }] of [
    [MAIN_WINDOW_KEY, windows.main],
    [POP_OUT, windows.popOut]
  ] as const) {
    const sub = stream.subscribeForWindow({
      windowKey,
      shareOf: () => SHARES[windowKey]!,
      onEvent: (event) => waiting.push(event)
    })
    onTestFinished(sub.unsubscribe)
    waiting.push({ type: 'snapshot', epoch: sub.epoch, seq: sub.seq, workspaces: sub.snapshot })
  }
  await windows.drawBoth()
  return {
    ...windows,
    publish: async (next: Files) => {
      store.parts.sessionSnapshots.setWorkspaceSession(session(next))
      await stream.replyAfterCommit(async () => ({}))
    }
  }
}

/** Both windows on a paired server, through this computer's one connection to it. */
async function showPaired(files: Files) {
  const cache = new RemoteServerLayoutCache(ENV)
  const partitions = new RemoteServerPureClientPartitions()
  partitions.onPureClientActivated(ENV)
  onTestFinished(() => partitions.dispose())
  const shareForWindow = (windowKey: string) => SHARES[windowKey]!
  const fanout = new RemoteServerWindowFanout(
    cache,
    shareForWindow,
    (_what, error) => {
      throw error
    },
    () => partitions.readDesktopOverlay(ENV)
  )
  let seq = 0
  /** What the server sends whole on every (re)connect. */
  const connect = (shown: Files | null, epoch = 'epoch'): void => {
    const applied = cache.applyFrame({
      type: 'snapshot',
      epoch,
      seq: ++seq,
      workspaces: shown
        ? [
            {
              key: WS,
              layout: {
                worktreeId: WS,
                groups: (['g1', 'g2'] as const).map((id) => ({
                  id,
                  tabIds: tabsOf(shown).flatMap((tab) => (tab.groupId === id ? [tab.id] : []))
                })),
                tabs: tabsOf(shown).map(({ id, name }) => ({
                  id,
                  kind: 'editor',
                  entityId: `/ws/${name}`,
                  executionHostId: 'local',
                  createdAt: 1,
                  customTitle: null,
                  color: null
                })),
                editorFiles: namesOf(shown).map(fileOf),
                browserTabs: []
              }
            }
          ]
        : []
    })
    if (applied.kind === 'resync') {
      throw new Error(applied.reason)
    }
    fanout.fanout(applied)
  }
  connect(files)
  applyRemoteDesktopOverlayPatch(
    { cacheFor: () => cache, shareForWindow, partitions },
    ENV,
    files.g1.includes('a.txt') ? MAIN_WINDOW_KEY : POP_OUT,
    {
      draftsSet: {
        [pureClientDraftTabKey(WS, '/ws/a.txt')]: { ...fileOf('a.txt'), dirtyDraftContent: 'typed' }
      }
    }
  )
  const windows = openWindows(toRuntimeExecutionHostId(ENV))
  const subscribe = (windowKey: string, { waiting }: { waiting: WorkspaceLayoutChangeFrame[] }) => {
    const sub = fanout.subscribe({
      subscriptionId: windowKey,
      windowKey,
      emit: (frame) => frame.type !== 'end' && waiting.push(frame)
    })
    sub.sendCachedSnapshot()
    onTestFinished(sub.unsubscribe)
    return sub
  }
  subscribe(MAIN_WINDOW_KEY, windows.main)
  const popOutStream = subscribe(POP_OUT, windows.popOut)
  await windows.drawBoth()
  return {
    ...windows,
    publish: async (next: Files) => connect(next),
    unlist: () => connect(null),
    /** Frames not drawn yet are lost, as when the stream breaks off. */
    resubscribePopOut: () => {
      popOutStream.unsubscribe()
      windows.popOut.waiting.length = 0
      subscribe(POP_OUT, windows.popOut)
    },
    reconnectToRestartedServer: (next: Files) => connect(next, 'next epoch')
  }
}

const BOTH: Files = { g1: ['a.txt', 'm.txt'], g2: ['a.txt', 'p.txt'] }
const POPPED_ONLY: Files = { g1: ['m.txt'], g2: ['a.txt', 'p.txt'] }
const CLOSED: Files = { g1: ['m.txt'], g2: ['p.txt'] }

beforeEach(() => {
  profileDir = mkdtempSync(join(tmpdir(), 'popped-out-texts-'))
  installFakeAppEnvironment({ getPath: () => profileDir })
  vi.stubGlobal('window', {
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => true
  })
})
afterEach(() => {
  setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} })
  vi.unstubAllGlobals()
  rmSync(profileDir, { recursive: true, force: true })
})

it('reopens a text both windows showed once when another client renames its file', async () => {
  const { main, popOut, drawBoth, publish } = await showLocally(BOTH)
  expect([main.texts(), popOut.texts()]).toEqual([['typed'], ['typed']])
  await publish({ g1: ['b.txt', 'm.txt'], g2: ['b.txt', 'p.txt'] })
  await drawBoth()
  expect([main.reopened(), popOut.reopened()]).toEqual([['typed'], []])
})

it.each(['same server', 'restarted server'])(
  'reopens a text both windows showed once when both tabs closed while disconnected from the %s',
  async (server) => {
    const { main, popOut, drawBoth, publish, reconnectToRestartedServer } = await showPaired(BOTH)
    expect([main.texts(), popOut.texts()]).toEqual([['typed'], ['typed']])
    await (server === 'same server' ? publish(CLOSED) : reconnectToRestartedServer(CLOSED))
    await drawBoth()
    expect([main.reopened(), popOut.reopened()]).toEqual([['typed'], []])
  }
)

it.each([
  ['this computer', showLocally],
  ['a paired server', showPaired]
])('reopens a text only the popped-out window of %s showed there', async (_host, show) => {
  const { main, popOut, drawBoth, publish } = await show(POPPED_ONLY)
  expect([main.texts(), popOut.texts()]).toEqual([[], ['typed']])
  await publish(CLOSED)
  await drawBoth()
  expect([main.reopened(), popOut.reopened()]).toEqual([[], ['typed']])
})

it.each([
  ['this computer', showLocally],
  ['a paired server', showPaired]
])('reopens nothing when the tab moves to the other window of %s', async (_host, show) => {
  const { main, popOut, drawBoth, publish } = await show(POPPED_ONLY)
  await publish({ g1: ['m.txt', 'a.txt'], g2: ['p.txt'] })
  await drawBoth()
  expect([main.texts(), popOut.texts()]).toEqual([['typed'], []])
  expect([main.reopened(), popOut.reopened()]).toEqual([[], []])
})

it('compares with what was on screen when an open and both closes arrive in one flush', async () => {
  const { main, popOut, drawBoth, publish } = await showLocally(BOTH)
  await publish(POPPED_ONLY)
  await publish(CLOSED)
  await drawBoth()
  expect([main.reopened(), popOut.reopened()]).toEqual([['typed'], []])
})

it('leaves the text to the owner when the popped-out window skipped the layout in between', async () => {
  const { main, popOut, drawBoth, publish } = await showLocally(POPPED_ONLY)
  popOut.next.draws = false
  await publish(BOTH)
  await drawBoth()
  popOut.next.draws = true
  await publish(CLOSED)
  await drawBoth()
  expect([main.reopened(), popOut.reopened()]).toEqual([['typed'], []])
})

it.each([
  { move: 'missed', reopens: [] },
  { move: 'seen in the same flush', reopens: ['typed'] },
  { move: 'aborted', reopens: ['typed'] }
])('reopens $reopens of a tab handed to another window when that move was $move', async (row) => {
  const { popOut, publish, resubscribePopOut } = await showPaired(POPPED_ONLY)
  const workspace = workspaceIdentityOf(toRuntimeExecutionHostId(ENV), WS)
  noteFilesGivenAway('move', [{ workspace, filePath: '/ws/a.txt' }])
  onTestFinished(() => takeBackGivenFiles('move'))
  if (row.move === 'aborted') {
    takeBackGivenFiles('move')
  } else {
    await publish({ g1: ['m.txt', 'a.txt'], g2: ['p.txt'] })
  }
  // The other window can have discarded the text by now.
  await publish(CLOSED)
  if (row.move === 'missed') {
    resubscribePopOut()
  }
  await popOut.draw()
  expect(popOut.reopened()).toEqual(row.reopens)
})

it.each(['let go', 'drawn anew', 'removed'])(
  'compares with nothing drawn before the workspace was %s',
  async (since) => {
    const { main, popOut, publish, unlist } = await showPaired(POPPED_ONLY)
    await publish(BOTH)
    await main.draw()
    if (since === 'removed') {
      unlist()
    }
    await publish(CLOSED)
    popOut.beThisWindow()
    if (since === 'let go') {
      popOut.sync.release()
    } else if (since === 'drawn anew') {
      popOut.sync.redraw([WS])
    }
    // All in one flush.
    await popOut.draw()
    expect(popOut.reopened()).toEqual([])
  }
)

it('knows nothing of a layout whose write failed', async () => {
  const { popOut, publish } = await showLocally(BOTH)
  await publish({ g1: ['m.txt'], g2: ['a.txt', 'p.txt', 'new.txt'] })
  popOut.beThisWindow()
  popOut.waiting.splice(0).forEach((frame) => popOut.sync.receive(frame))
  popOut.next.writeFails = true
  expect(() => popOut.sync.start()).toThrow('write failed')
  await publish(CLOSED)
  await popOut.draw()
  expect(popOut.reopened()).toEqual([])
})

it('tells apart two hosts that share a workspace id', () => {
  const drawn = createDrawnFilesElsewhere()
  const layout = { worktreeId: WS, groups: [], tabs: [], editorFiles: [], browserTabs: [] }
  drawn.noteDrawn([WS], { [WS]: { ...layout, filesInOtherWindows: [] } }, () => 'local')
  expect(drawn.showedAlone(WS, 'local', '/ws/a.txt')).toBe(true)
  expect(drawn.showedAlone(WS, 'ssh:box', '/ws/a.txt')).toBe(false)
})

it.each([
  'discard',
  'save newer',
  'keep',
  'unlisted',
  'return',
  'retry',
  'late retry',
  'twice',
  'remove',
  'retired',
  'downgraded',
  'waiting text',
  'failed removal'
] as const)('finishes handing off a failed draft after backend loss (%s)', async (action) => {
  const entry = newOverlayEntry()
  const store = createTestStore()
  const file = fileOf('a.txt')
  const filePath = file.filePath
  const openFiles = [
    { ...file, id: filePath, mode: 'edit' as const, isDirty: true, runtimeEnvironmentId: ENV }
  ]
  store.setState({ openFiles, editorDrafts: { [filePath]: 'typed' } })
  const key = pureClientDraftTabKey(WS, filePath)
  const first = Promise.withResolvers<boolean>()
  const retry = Promise.withResolvers<boolean>()
  let failing = true
  let failRemoval = action === 'failed removal'
  let retrying = action === 'retry' || action === 'late retry'
  let listed = true
  let backend!: (online: boolean) => void
  const session = {
    listPureClientFrozen: async () => (listed ? [ENV] : []),
    savePureClientDesktopOverlay: async (_: string, patch: PureClientDesktopOverlayPatch) => {
      if (failing) {
        return first.promise
      }
      if (retrying && patch.draftsSet) {
        return retry.promise
      }
      if (failRemoval && patch.draftsRemove) {
        failRemoval = false
        return false
      }
      applyOverlayPatchToEntry(entry, 'A', patch, () => true, { draft: () => true })
      return true
    }
  }
  vi.stubGlobal('window', {
    ...window,
    api: {
      session,
      ssh: {
        onBackendConnectionChanged: (cb: typeof backend) => {
          backend = cb
        }
      }
    }
  })
  const stop = installPureClientOverlaySavers(store)
  const controller = createPureClientFreezeController(ENV, store.getState)
  try {
    controller.setLive(true)
    setPureClientPartitionFrozen(ENV, true)
    await new Promise<void>((resolve) => setImmediate(resolve))
    store.setState({ openFiles: [], editorDrafts: {} })
    backend(false)
    controller.setLive(false)
    first.resolve(false)
    await new Promise<void>((resolve) => setImmediate(resolve))
    failing = false
    const reconcile = (status: ReturnType<typeof runtimeStatusEntry>) => {
      const statuses = new Map([[ENV, status]])
      const streams = createServerStreamReconciler(() => statuses, vi.fn(), vi.fn())
      streams.reconcile([runtimeEnvironment(ENV, 'r1', 1)], statuses)
    }
    if (action === 'retired') {
      reconcile(runtimeStatusEntry('r1', true, true))
    }
    listed = action !== 'unlisted' && action !== 'downgraded'
    backend(true)
    await new Promise<void>((resolve) => setImmediate(resolve))
    if (action === 'downgraded') {
      reconcile(runtimeStatusEntry('r1', false))
      setPureClientPartitionFrozen(ENV, true)
    }
    if (action === 'retired' || action === 'downgraded') {
      controller.setLive(true)
      await flushPureClientDesktopOverlays()
      expect(Object.values(entry.byWindow).flatMap((bucket) => Object.keys(bucket.drafts))).toEqual(
        []
      )
      return
    }
    expect(pendingHandovers(ENV).size).toBe(1)
    if (action === 'waiting text') {
      store.setState({
        strandedEditorDrafts: {
          [WS]: [{ ...file, runtimeEnvironmentId: ENV, dirtyDraftContent: 'waiting' }]
        }
      })
      await flushPureClientDesktopOverlays()
      controller.setLive(true)
      expect(entry.byWindow.A?.drafts[key]?.dirtyDraftContent).toBe('waiting')
      return
    }
    if (action === 'twice') {
      backend(false)
      backend(true)
      await new Promise<void>((resolve) => setImmediate(resolve))
      expect(pendingHandovers(ENV).size).toBe(1)
    }
    if (action === 'return') {
      store.setState({
        openFiles,
        editorDrafts: { [filePath]: 'returned' }
      })
    }
    if (action === 'remove') {
      setPureClientPartitionFrozen(ENV, false)
      forgetTextsHadOf(ENV)
      entry.byWindow = {}
      setPureClientPartitionFrozen(ENV, true)
    }
    if (retrying) {
      if (action === 'late retry') {
        controller.setLive(true)
      }
      retrying = false
      retry.resolve(false)
      await new Promise<void>((resolve) => setImmediate(resolve))
    }
    if (!listed) {
      expect(listFrozenPureClientEnvironments()).toEqual([])
      setPureClientPartitionFrozen(ENV, true)
    }
    controller.setLive(true)
    await flushPureClientDesktopOverlays()
    await flushPureClientDesktopOverlays()
    expect(pendingHandovers(ENV).size).toBe(0)
    if (action === 'return' || action === 'remove') {
      expect(entry.byWindow.A?.drafts[key]?.dirtyDraftContent).toBe(
        action === 'return' ? 'returned' : undefined
      )
      return
    }
    const moved = Object.values(entry.byWindow).find((bucket) => bucket.drafts[key])?.drafts[key]
    expect(entry.byWindow.A?.drafts[key]).toBeUndefined()
    expect(moved?.dirtyDraftContent).toBe('typed')
    const draft = { ...moved!, startedHere: undefined }
    const receive = (patch: PureClientDesktopOverlayPatch) =>
      applyOverlayPatchToEntry(entry, 'B', patch, () => true)
    receive({ draftsSet: { [key]: draft } })
    if (action === 'save newer') {
      receive({ draftsSet: { [key]: { ...draft, dirtyDraftContent: 'newer' } } })
    }
    if (action === 'discard' || action === 'save newer') {
      receive({ draftsRemove: [key], draftsEnded: [key] })
    }
    expect(
      Object.values(entry.byWindow).flatMap((bucket) => bucket.drafts[key]?.dirtyDraftContent ?? [])
    ).toEqual(action === 'discard' || action === 'save newer' ? [] : ['typed'])
  } finally {
    controller.close()
    stop()
  }
})
