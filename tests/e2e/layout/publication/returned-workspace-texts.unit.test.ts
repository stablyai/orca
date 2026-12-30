// A paired host's lists leave a workspace out for a moment: this computer's main and window, joined as in the app.
import { toast } from 'sonner'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf
} from '../../../../src/shared/window-ownership/window-claims'
import type { WorkspaceShare } from '../../../../src/shared/window-ownership/window-group-claims'
import { toRuntimeExecutionHostId } from '../../../../src/shared/execution-host/execution-host'
import {
  pureClientDraftTabKey,
  type PureClientDesktopOverlayPatch
} from '../../../../src/shared/workspace-session/pure-client-desktop-overlay'
import { unsavedDraftFiles } from '../../../../src/shared/workspace-session/repeated-editor-files'
import type { WorkspaceSessionState } from '../../../../src/shared/workspace-session/workspace-session-state-types'
import type { WorkspaceLayoutChangeFrame } from '../../../../src/shared/workspace-layout/published-layout/workspace-layout-stream-frames'
import { getDefaultWorkspaceSession } from '../../../../src/shared/orca-profiles/constants'
import { RemoteServerLayoutCache } from '../../../../src/main/runtime/workspace-layout/remote-server-layout-cache'
import {
  extractRemoteStructuralDelta,
  snapshotMapFromRemoteCache
} from '../../../../src/main/runtime/workspace-layout/remote-server-layout-types'
import { applyRemoteDesktopOverlayPatch } from '../../../../src/main/runtime/workspace-layout/remote-server-overlay-drafts'
import { RemoteServerPureClientPartitions } from '../../../../src/main/runtime/workspace-layout/remote-server-pure-client-partitions'
import { RemoteServerWindowFanout } from '../../../../src/main/runtime/workspace-layout/remote-server-window-fanout'
import { installServerLayoutFrames } from '@/runtime/workspace-layout/server/server-layout-frames'
import { installFrozenPureClientOverlayOwner } from '@/runtime/workspace-layout/server/pure-client-overlay-flush'
import { setPureClientPartitionFrozen } from '@/runtime/web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import {
  mirrorSnapshot,
  runtimeEnvironment,
  runtimeStatusEntry,
  settle
} from '@/runtime/workspace-layout/server/testing/server-layout-frames.test-fixture'
import { registerSessionWriteFlush } from '@/lib/workspace/persistence/open-draft-save'
import { mergeFetchedWorktrees } from '@/store/slices/worktrees/listing/fetched-worktree-merge'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { setWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import type { RuntimeLayoutStreamStatus } from '@/runtime/workspace-layout/frames/runtime-layout-client'
import { useAppStore } from '@/store/index'
import { recoverStrandedEditorDrafts } from '@/components/editor/model-lifetime/retention/stranded-editor-draft-recovery'

const ENV = 'env-returned'
const HOST = toRuntimeExecutionHostId(ENV)
const [HERE, AWAY] = ['repo::/here', 'repo::/away']
const FILE = '/away/a.txt'
const FOLDER = 'folder:notes'
const SECOND = 'second'
const mocks = vi.hoisted(() => ({
  recoveredCopies: new Array<string>(),
  refuse: (): void => {},
  copyCreated: Promise.resolve(),
  subscribe: (
    _onFrame: (frame: WorkspaceLayoutChangeFrame) => void
  ): { close: () => void; redraw: () => void } => ({ close() {}, redraw() {} })
}))
vi.mock('@/runtime/workspace-layout/frames/runtime-layout-client', () => ({
  subscribeRuntimeLayout: (
    _target: unknown,
    _params: unknown,
    onFrame: (frame: WorkspaceLayoutChangeFrame) => void,
    onStatus: (status: RuntimeLayoutStreamStatus) => void
  ) => {
    mocks.refuse = () => onStatus({ state: 'refused' })
    return mocks.subscribe(onFrame)
  }
}))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', async (original) => ({
  ...(await original<object>()),
  callRuntimeRpc: async () => ({ ok: true, result: {} })
}))

vi.mock('@/lib/editor/file-operations/create-untitled-markdown', () => ({
  createUntitledMarkdownFile: async (path: string, worktreeId: string) => {
    mocks.recoveredCopies.push(path)
    await mocks.copyCreated
    const relativePath = `recovered-${mocks.recoveredCopies.length}.txt`
    return {
      filePath: `${path}/${relativePath}`,
      relativePath,
      worktreeId,
      language: 'plaintext',
      isUntitled: true,
      mode: 'edit'
    }
  }
}))

let profileDir: string
let partitions: RemoteServerPureClientPartitions
let cache: RemoteServerLayoutCache
let fanout: RemoteServerWindowFanout
let uninstall = (): void => {}
let seq = 0
let redraws = 0
let shares: Record<string, WorkspaceShare> = {}
let saved: WorkspaceSessionState
const patches: PureClientDesktopOverlayPatch[] = []

const shareForWindow = (windowKey: string): WorkspaceShare => shares[windowKey] ?? { kind: 'all' }
const layouts = {
  cacheFor: () => cache,
  shareForWindow,
  get partitions() {
    return partitions
  }
}

function connectToHost(): void {
  cache = new RemoteServerLayoutCache(ENV)
  fanout = new RemoteServerWindowFanout(
    cache,
    shareForWindow,
    (_what, error) => {
      throw error
    },
    () => partitions.readDesktopOverlay(ENV)
  )
}

const layoutOf = (key: string, withFile: boolean) => ({
  worktreeId: key,
  groups: [{ id: 'g', tabIds: withFile ? ['tab'] : [] }],
  tabs: withFile
    ? [
        {
          id: 'tab',
          kind: 'editor' as const,
          entityId: FILE,
          executionHostId: 'local' as const,
          createdAt: 1,
          customTitle: null,
          color: null
        }
      ]
    : [],
  editorFiles: withFile
    ? [{ filePath: FILE, relativePath: 'a.txt', worktreeId: key, language: 'plaintext' }]
    : [],
  browserTabs: []
})

function hostPublishes(...workspaces: { key: string; withFile: boolean }[]): void {
  const applied = cache.applyFrame({
    type: 'snapshot',
    epoch: 'epoch',
    seq: ++seq,
    workspaces: workspaces.map(({ key, withFile }) => ({ key, layout: layoutOf(key, withFile) }))
  })
  if (applied.kind === 'resync') {
    throw new Error(applied.reason)
  }
  const delta = extractRemoteStructuralDelta(applied)
  if (delta) {
    partitions.noteCacheCommit(ENV, cache, delta)
  }
  fanout.fanout(applied)
}

const row = (id: string) =>
  makeWorktree({ id, repoId: 'repo', path: id.slice('repo::'.length), hostId: HOST })

/** The host's worktree list, which the window fetches apart from the layouts. */
function hostLists(...ids: string[]): void {
  const { setState, getState } = useAppStore
  mergeFetchedWorktrees(setState, getState, {
    repoId: 'repo',
    hostId: HOST,
    ownerWasMissingAtStart: false,
    requestStartedWorktrees: getState().worktreesByRepo.repo,
    refresh: {
      status: 'admitted',
      executionHostId: HOST,
      result: {
        repoId: 'repo',
        authoritative: true,
        source: 'git',
        worktrees: ids.map((id) => ({
          ...row(id),
          ownership: 'orca-managed',
          selectedCheckout: false,
          visible: true
        }))
      }
    }
  })
}

const shownTexts = () => {
  const { openFiles, editorDrafts, strandedEditorDrafts } = useAppStore.getState()
  return {
    tabs: openFiles.map((file) => [file.filePath, editorDrafts[file.id]]),
    waiting: Object.values(strandedEditorDrafts)
      .flat()
      .map(({ dirtyDraftContent }) => dirtyDraftContent)
  }
}

const keptTexts = (key: string) =>
  partitions
    .readDesktopOverlay(ENV)
    ?.openFilesWithDrafts?.[key]?.map(({ dirtyDraftContent }) => dirtyDraftContent)

const allKeptTexts = () =>
  unsavedDraftFiles(partitions.readDesktopOverlay(ENV)?.openFilesWithDrafts?.[AWAY] ?? []).map(
    ({ dirtyDraftContent }) => dirtyDraftContent
  )

async function typeText(key: string): Promise<void> {
  const { openFiles, setEditorDraft, markFileDirty } = useAppStore.getState()
  const { id } = openFiles.find(({ worktreeId }) => worktreeId === key)!
  setEditorDraft(id, 'typed')
  markFileDirty(id, true)
  await vi.waitFor(() => expect(keptTexts(key)).toEqual(['typed']))
}

/** A folder of the host with an unsaved text; returns the host's other workspace. */
async function showFolder() {
  useAppStore.setState({
    projectGroups: [
      {
        id: 'g',
        name: 'g',
        parentPath: null,
        parentGroupId: null,
        createdFrom: 'manual',
        tabOrder: 0,
        isCollapsed: false,
        color: null,
        createdAt: 0,
        updatedAt: 0,
        executionHostId: HOST
      }
    ],
    folderWorkspaces: [
      {
        id: 'notes',
        projectGroupId: 'g',
        name: 'Notes',
        folderPath: '/away',
        linkedTask: null,
        comment: '',
        isArchived: false,
        isUnread: false,
        isPinned: false,
        sortOrder: 0,
        lastActivityAt: 0,
        createdAt: 0,
        updatedAt: 0,
        executionHostId: HOST
      }
    ],
    wslMovedProjects: [
      {
        kind: 'folder',
        id: 'notes',
        displayName: 'Notes',
        path: 'notes',
        distro: 'Ubuntu',
        localChatIds: ['kept']
      }
    ]
  })
  const here = { key: HERE, withFile: false }
  hostPublishes(here, { key: FOLDER, withFile: true })
  await settle()
  await typeText(FOLDER)
  return here
}

beforeEach(async () => {
  profileDir = mkdtempSync(join(tmpdir(), 'returned-texts-'))
  partitions = new RemoteServerPureClientPartitions()
  shares = {}
  saved = getDefaultWorkspaceSession()
  const freezeListeners = new Set<(e: { environmentId: string; frozen: boolean }) => void>()
  partitions.initialize(profileDir, {
    getLiveWindowKeys: () => [
      MAIN_WINDOW_KEY,
      ...Object.keys(shares).filter((key) => key === SECOND)
    ],
    readStoredSession: () => saved,
    onHandBackToStore: (_hostId, session) => {
      saved = session
    },
    onFreezeChanged: (environmentId, frozen) =>
      freezeListeners.forEach((fn) => fn({ environmentId, frozen }))
  })
  await partitions.ready()
  partitions.onPureClientActivated(ENV)
  connectToHost()
  mocks.subscribe = (onFrame) => {
    const open = () =>
      fanout.subscribe({
        subscriptionId: 's',
        windowKey: MAIN_WINDOW_KEY,
        emit: (frame) => {
          if (frame.type === 'snapshot' || frame.type === 'records') {
            onFrame(frame)
          }
        }
      })
    let stream = open()
    return {
      close: () => stream.unsubscribe(),
      redraw: () => {
        redraws++
        stream.unsubscribe()
        stream = open()
      }
    }
  }
  patches.length = 0
  mocks.recoveredCopies.length = 0
  redraws = 0
  mocks.copyCreated = Promise.resolve()
  vi.stubGlobal('window', {
    api: {
      worktrees: {},
      session: {
        get: async () => partitions.readLastSeenSession(HOST) ?? getDefaultWorkspaceSession(),
        flush: async () => partitions.overlay.flushOrThrow(),
        savePureClientDesktopOverlay: async (
          _env: string,
          patch: PureClientDesktopOverlayPatch
        ) => {
          patches.push(patch)
          applyRemoteDesktopOverlayPatch(layouts, ENV, MAIN_WINDOW_KEY, patch)
        },
        setPureClientFrozen: async (_env: string, frozen: boolean) =>
          partitions.setHandoverSettled(ENV, frozen, snapshotMapFromRemoteCache(cache)),
        onPureClientFrozenChanged: (
          cb: (e: { environmentId: string; frozen: boolean }) => void
        ) => {
          freezeListeners.add(cb)
          return () => freezeListeners.delete(cb)
        }
      }
    },
    dispatchEvent: () => true,
    addEventListener: () => {},
    removeEventListener: () => {}
  })
  vi.spyOn(toast, 'warning').mockReturnValue('notice')
  vi.spyOn(toast, 'dismiss').mockReturnValue('notice')
  setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} }, { hydrated: true })
  hostPublishes({ key: HERE, withFile: false }, { key: AWAY, withFile: true })
  registerSessionWriteFlush(async () => {})
  useAppStore.setState({
    workspaceSessionReady: true,
    hydrationSucceeded: true,
    repos: [
      {
        id: 'repo',
        path: '/repo',
        displayName: 'repo',
        badgeColor: '',
        addedAt: 0,
        executionHostId: HOST
      }
    ],
    worktreesByRepo: { repo: [row(HERE), row(AWAY)] },
    runtimeEnvironments: [runtimeEnvironment(ENV, 'r1', 1)],
    runtimeEnvironmentCatalogHydrated: true
  })
  const stopOwner = installFrozenPureClientOverlayOwner(useAppStore)
  const stopFrames = installServerLayoutFrames(useAppStore)
  uninstall = () => {
    stopFrames()
    stopOwner()
    setPureClientPartitionFrozen(ENV, false)
  }
  useAppStore.setState({
    runtimeStatusByEnvironmentId: new Map([[ENV, runtimeStatusEntry('r1', true)]])
  })
  await settle()
  await typeText(AWAY)
})

afterEach(() => {
  uninstall()
  partitions.dispose()
  useAppStore.setState(useAppStore.getInitialState(), true)
  setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} }, { hydrated: false })
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  rmSync(profileDir, { recursive: true, force: true })
})

it.each(['after', 'before'])(
  'shows the text again when only the worktree list left its workspace out, back %s the window reported it',
  async (order) => {
    patches.length = 0
    hostLists(HERE)
    expect(shownTexts()).toEqual({ tabs: [], waiting: [] })
    await vi.waitFor(() => expect(toast.warning).toHaveBeenCalledOnce())
    if (order === 'after') {
      await vi.waitFor(() => expect(patches).toHaveLength(1))
    }
    hostLists(HERE, AWAY)
    await vi.waitFor(() => expect(toast.dismiss).toHaveBeenCalledWith('notice'))
    expect(shownTexts()).toEqual({ tabs: [[FILE, 'typed']], waiting: [] })
    expect(keptTexts(AWAY)).toEqual(['typed'])
  }
)

it('does not show a discarded text again that an earlier return had brought', async () => {
  hostLists(HERE)
  hostLists(HERE, AWAY)
  await vi.waitFor(() => expect(shownTexts().tabs).toEqual([[FILE, 'typed']]))
  const { openFiles, clearEditorDraft, markFileDirty } = useAppStore.getState()
  markFileDirty(openFiles[0]!.id, false)
  clearEditorDraft(openFiles[0]!.id)
  await vi.waitFor(() => expect(keptTexts(AWAY)).toBeUndefined())

  hostLists(HERE)
  hostLists(HERE, AWAY)
  await vi.waitFor(() => expect(shownTexts().tabs).toHaveLength(1))
  expect(shownTexts()).toEqual({ tabs: [[FILE, undefined]], waiting: [] })
})

it('keeps the text of a missing folder that still shows a chat of this computer', async () => {
  const here = await showFolder()
  const chat = {
    id: 'tab-kept',
    entityId: 'kept',
    groupId: 'g',
    worktreeId: FOLDER,
    contentType: 'agent-session' as const,
    agentSessionAgent: 'claude' as const,
    label: 'Chat',
    customLabel: null,
    color: null,
    sortOrder: 1,
    createdAt: 0,
    executionHostId: 'local' as const
  }
  useAppStore.setState(({ unifiedTabsByWorktree, groupsByWorktree }) => ({
    unifiedTabsByWorktree: {
      ...unifiedTabsByWorktree,
      [FOLDER]: [...unifiedTabsByWorktree[FOLDER]!, chat]
    },
    groupsByWorktree: {
      ...groupsByWorktree,
      [FOLDER]: groupsByWorktree[FOLDER]!.map((group) => ({
        ...group,
        tabOrder: [...group.tabOrder, chat.id]
      }))
    }
  }))
  patches.length = 0

  hostPublishes(here)
  await vi.waitFor(() => expect(patches).toHaveLength(1))
  expect(useAppStore.getState().groupsByWorktree[FOLDER]?.[0]?.tabOrder).toEqual([chat.id])
  expect(shownTexts()).toEqual({ tabs: [], waiting: [] })
  expect(keptTexts(FOLDER)).toEqual(['typed'])

  hostPublishes(here, { key: FOLDER, withFile: true })
  await settle()
  expect(shownTexts()).toEqual({ tabs: [[FILE, 'typed']], waiting: [] })
})

it('draws workspaces that are listed again one after the other from one snapshot', async () => {
  hostLists()
  hostLists(HERE)
  hostLists(HERE, AWAY)
  await vi.waitFor(() => expect(shownTexts().tabs).toEqual([[FILE, 'typed']]))
  expect(Object.keys(useAppStore.getState().groupsByWorktree).sort()).toEqual([AWAY, HERE])
  expect(redraws).toBe(1)
})

it.each([
  ['a first text', undefined],
  ['a newer text', 'typed']
])('keeps %s typed just before the host left the workspace out', async (_name, saved) => {
  const { openFiles, setEditorDraft, clearEditorDraft, markFileDirty } = useAppStore.getState()
  const { id } = openFiles.find(({ worktreeId }) => worktreeId === AWAY)!
  if (saved === undefined) {
    markFileDirty(id, false)
    clearEditorDraft(id)
    await vi.waitFor(() => expect(keptTexts(AWAY)).toBeUndefined())
  }
  setEditorDraft(id, 'typed later')
  markFileDirty(id, true)
  patches.length = 0

  hostPublishes({ key: HERE, withFile: false })
  await vi.waitFor(() => expect(patches).toHaveLength(2))
  expect(shownTexts()).toEqual({ tabs: [], waiting: [] })
  expect(keptTexts(AWAY)).toEqual(['typed later'])

  hostPublishes({ key: HERE, withFile: false }, { key: AWAY, withFile: true })
  await vi.waitFor(() => expect(shownTexts().tabs).toEqual([[FILE, 'typed later']]))
  expect(keptTexts(AWAY)).toEqual(['typed later'])
})

const setHostStatus = (isDisconnected: boolean): void =>
  useAppStore.setState({
    runtimeStatusByEnvironmentId: new Map([[ENV, runtimeStatusEntry('r1', true, isDisconnected)]])
  })

async function disconnect(): Promise<void> {
  partitions.onConnectionRetired(ENV)
  connectToHost()
  setHostStatus(true)
  await settle()
}

function typeInSecondWindow(): void {
  applyRemoteDesktopOverlayPatch(layouts, ENV, SECOND, {
    draftsSet: {
      [pureClientDraftTabKey(AWAY, FILE)]: {
        filePath: FILE,
        relativePath: 'a.txt',
        worktreeId: AWAY,
        language: 'plaintext',
        runtimeEnvironmentId: ENV,
        dirtyDraftContent: 'typed in the second window'
      }
    }
  })
}

function discardShownTexts(): void {
  const { openFiles, clearEditorDraft, markFileDirty } = useAppStore.getState()
  for (const { id } of openFiles) {
    markFileDirty(id, false)
    clearEditorDraft(id)
  }
}

/** The window's older tab mirror lists the host's tabs before the layout stream's first frame. */
function drawMirror(): void {
  mirrorSnapshot(useAppStore, ENV, {
    worktree: AWAY,
    publicationEpoch: 'epoch',
    snapshotVersion: 1,
    activeGroupId: 'g',
    activeTabId: 'tab',
    activeTabType: 'file',
    tabs: [
      {
        type: 'file',
        id: 'tab',
        title: 'a.txt',
        filePath: FILE,
        relativePath: 'a.txt',
        language: 'plaintext',
        isActive: true,
        isDirty: false
      }
    ]
  })
}

async function connectAgain(): Promise<void> {
  partitions.onPureClientActivated(ENV)
  setHostStatus(false)
  await settle()
  hostPublishes({ key: HERE, withFile: false }, { key: AWAY, withFile: true })
  await settle()
}

it('shows the text of a second window that Disconnect closed after the next Connect', async () => {
  shares = { [MAIN_WINDOW_KEY]: { kind: 'none' }, [SECOND]: { kind: 'all' } }
  fanout.publishOwnerChange([workspaceIdentityOf(HOST, AWAY)])
  await vi.waitFor(() => expect(shownTexts().tabs).toEqual([]))
  typeInSecondWindow()
  await disconnect()
  shares = {}
  partitions.onWindowClosed(SECOND, () => undefined)

  drawMirror()
  await connectAgain()
  await vi.waitFor(() =>
    expect(shownTexts()).toEqual({ tabs: [[FILE, 'typed in the second window']], waiting: [] })
  )
  expect(keptTexts(AWAY)).toEqual(['typed in the second window'])
})

it.each([
  ['', false],
  [', over a Connect that brought no tabs', true]
])(
  'does not show a text again that this window discarded while disconnected%s',
  async (_, fails) => {
    await disconnect()
    discardShownTexts()
    if (fails) {
      setHostStatus(false)
      await settle()
      await disconnect()
    }
    // Connected before the window's next save of its session.
    drawMirror()
    await connectAgain()
    await vi.waitFor(() => expect(keptTexts(AWAY)).toBeUndefined())
    expect(shownTexts()).toEqual({ tabs: [[FILE, undefined]], waiting: [] })
  }
)

it('shows the text of a closed second window in the tab this one has of the same file', async () => {
  discardShownTexts()
  await vi.waitFor(() => expect(keptTexts(AWAY)).toBeUndefined())
  shares = { [SECOND]: { kind: 'all' } }
  typeInSecondWindow()
  await disconnect()
  shares = {}
  partitions.onWindowClosed(SECOND, () => undefined)

  patches.length = 0
  await connectAgain()
  await vi.waitFor(() =>
    expect(shownTexts()).toEqual({ tabs: [[FILE, 'typed in the second window']], waiting: [] })
  )
  await vi.waitFor(() => expect(patches).not.toHaveLength(0))
  expect(patches.flatMap(({ draftsRemove = [] }) => draftsRemove)).toEqual([])
  expect(keptTexts(AWAY)).toEqual(['typed in the second window'])
})

async function closeSecondWindowOverDisconnect(): Promise<void> {
  shares = { [SECOND]: { kind: 'all' } }
  typeInSecondWindow()
  await disconnect()
  shares = {}
  partitions.onWindowClosed(SECOND, () => undefined)
}

it('keeps the text of a closed second window beside the one this window has of the same file', async () => {
  await closeSecondWindowOverDisconnect()
  patches.length = 0
  await connectAgain()
  await vi.waitFor(() => expect(patches).not.toHaveLength(0))
  expect(shownTexts()).toEqual({ tabs: [[FILE, 'typed']], waiting: [] })
  expect(allKeptTexts()).toEqual(['typed', 'typed in the second window'])
})

it('shows the text of a closed second window once this one discarded its own while disconnected', async () => {
  await closeSecondWindowOverDisconnect()
  discardShownTexts()
  patches.length = 0
  await connectAgain()
  await vi.waitFor(() =>
    expect(shownTexts()).toEqual({ tabs: [[FILE, 'typed in the second window']], waiting: [] })
  )
  await vi.waitFor(() => expect(patches).not.toHaveLength(0))
  expect(keptTexts(AWAY)).toEqual(['typed in the second window'])

  discardShownTexts()
  await vi.waitFor(() => expect(keptTexts(AWAY)).toBeUndefined())
})

it('forgets the text of a second window that stayed open over Disconnect once it discards it', async () => {
  discardShownTexts()
  await vi.waitFor(() => expect(allKeptTexts()).toEqual([]))
  shares = { [MAIN_WINDOW_KEY]: { kind: 'none' }, [SECOND]: { kind: 'all' } }
  fanout.publishOwnerChange([workspaceIdentityOf(HOST, AWAY)])
  await vi.waitFor(() => expect(shownTexts().tabs).toEqual([]))
  typeInSecondWindow()
  await disconnect()
  await connectAgain()
  // The open window sends what it still shows.
  typeInSecondWindow()
  expect(allKeptTexts()).toEqual(['typed in the second window'])

  applyRemoteDesktopOverlayPatch(layouts, ENV, SECOND, {
    draftsRemove: [pureClientDraftTabKey(AWAY, FILE)]
  })
  expect(allKeptTexts()).toEqual([])
})

/** At a start no tab of this window shows the texts yet, so they wait beside them. */
async function startAgain(connect = connectAgain): Promise<void> {
  const waiting = partitions.readDesktopOverlay(ENV)?.openFilesWithDrafts?.[AWAY]
  useAppStore.setState({
    openFiles: [],
    editorDrafts: {},
    unifiedTabsByWorktree: {},
    groupsByWorktree: {},
    activeWorktreeId: HERE,
    activeWorkspaceExecutionHostId: HOST,
    workspaceSessionReady: true,
    strandedEditorDrafts: { [AWAY]: unsavedDraftFiles(waiting ?? []) }
  })
  recoverStrandedEditorDrafts()
  await connect()
}

it('opens a text set aside at a start once, in the tab the first frame brings', async () => {
  discardShownTexts()
  await vi.waitFor(() => expect(allKeptTexts()).toEqual([]))
  await closeSecondWindowOverDisconnect()
  await startAgain()
  await vi.waitFor(() =>
    expect(shownTexts()).toEqual({ tabs: [[FILE, 'typed in the second window']], waiting: [] })
  )
  expect(mocks.recoveredCopies).toEqual([])
})

it("recovers the text of a closed second window beside this one's own at a start", async () => {
  await closeSecondWindowOverDisconnect()
  await startAgain()
  await vi.waitFor(() => expect(mocks.recoveredCopies).toHaveLength(1))
  expect(shownTexts().tabs).toContainEqual([FILE, 'typed'])
})

it('waits for the tab of a workspace whose project is listed only after the first frame', async () => {
  discardShownTexts()
  await vi.waitFor(() => expect(allKeptTexts()).toEqual([]))
  await closeSecondWindowOverDisconnect()
  const { repos, worktreesByRepo } = useAppStore.getState()
  await startAgain(async () => {
    useAppStore.setState({ repos: [], worktreesByRepo: {} })
    await connectAgain()
    expect(shownTexts().tabs).toEqual([])
    useAppStore.setState({ repos, worktreesByRepo })
  })
  await vi.waitFor(() =>
    expect(shownTexts()).toEqual({ tabs: [[FILE, 'typed in the second window']], waiting: [] })
  )
  expect(mocks.recoveredCopies).toEqual([])
})

it('recovers a text when the host refuses to send its layouts', async () => {
  await closeSecondWindowOverDisconnect()
  await startAgain(async () => {
    partitions.onPureClientActivated(ENV)
    setHostStatus(false)
    await settle()
    expect(mocks.recoveredCopies).toEqual([])
    mocks.refuse()
  })
  await vi.waitFor(() => expect(mocks.recoveredCopies).toHaveLength(2))
})

it("keeps a server's text until the new file with it is saved", async () => {
  vi.spyOn(console, 'warn').mockReturnValue()
  const flush = vi.spyOn(window.api.session, 'flush').mockRejectedValue(new Error('disk full'))
  await closeSecondWindowOverDisconnect()
  await startAgain(async () => {
    partitions.onPureClientActivated(ENV)
    setHostStatus(false)
    await settle()
    mocks.refuse()
  })
  await vi.waitFor(() => expect(flush).toHaveBeenCalled())
  expect(mocks.recoveredCopies).toHaveLength(2)
  expect(allKeptTexts().toSorted()).toEqual(['typed', 'typed in the second window'])
  flush.mockResolvedValue()
  await vi.waitFor(() => expect(allKeptTexts()).toEqual([]), { timeout: 5_000 })
  expect(mocks.recoveredCopies).toHaveLength(2)
})

it('keeps a text whose own tab closes while another waiting text opens', async () => {
  let finishCopy = (): void => {}
  mocks.copyCreated = new Promise((resolve) => (finishCopy = resolve))
  const waiting = (relativePath: string, dirtyDraftContent: string) => ({
    filePath: `/away/${relativePath}`,
    relativePath,
    worktreeId: AWAY,
    language: 'plaintext',
    runtimeEnvironmentId: ENV,
    dirtyDraftContent
  })
  useAppStore.setState({
    activeWorktreeId: HERE,
    activeWorkspaceExecutionHostId: HOST,
    workspaceSessionReady: true,
    strandedEditorDrafts: { [AWAY]: [waiting('a.txt', 'typed'), waiting('b.txt', 'other')] }
  })
  recoverStrandedEditorDrafts()
  await settle()
  hostPublishes({ key: HERE, withFile: false })
  hostLists(HERE)
  await settle()
  finishCopy()
  await vi.waitFor(() => expect(shownTexts().waiting).toEqual([]))
  await settle()
  const kept = partitions.readDesktopOverlay(ENV)?.openFilesWithDrafts?.[AWAY]
  expect(kept?.map((file) => [file.filePath, file.dirtyDraftContent])).toEqual([
    [FILE, 'typed'],
    ['/away/recovered-1.txt', 'other']
  ])

  hostPublishes({ key: HERE, withFile: false }, { key: AWAY, withFile: true })
  hostLists(HERE, AWAY)
  await vi.waitFor(() => expect(shownTexts().tabs).toContainEqual([FILE, 'typed']))
})
