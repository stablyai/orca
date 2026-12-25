// A paired host's lists leave a workspace out for a moment: this computer's main and window, joined as in the app.
import { toast } from 'sonner'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { MAIN_WINDOW_KEY } from '../../../../src/shared/window-ownership/window-claims'
import { toRuntimeExecutionHostId } from '../../../../src/shared/execution-host/execution-host'
import type { PureClientDesktopOverlayPatch } from '../../../../src/shared/workspace-session/pure-client-desktop-overlay'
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
import {
  runtimeEnvironment,
  runtimeStatusEntry,
  settle
} from '@/runtime/workspace-layout/server/testing/server-layout-frames.test-fixture'
import { mergeFetchedWorktrees } from '@/store/slices/worktrees/listing/fetched-worktree-merge'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { setWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store/index'

const ENV = 'env-returned'
const HOST = toRuntimeExecutionHostId(ENV)
const [HERE, AWAY] = ['repo::/here', 'repo::/away']
const FILE = '/away/a.txt'
const FOLDER = 'folder:notes'
const mocks = vi.hoisted(() => ({
  subscribe: (
    _onFrame: (frame: WorkspaceLayoutChangeFrame) => void
  ): { close: () => void; resync: () => void } => ({ close() {}, resync() {} })
}))
vi.mock('@/runtime/workspace-layout/frames/runtime-layout-client', () => ({
  subscribeRuntimeLayout: (
    _target: unknown,
    _params: unknown,
    onFrame: (frame: WorkspaceLayoutChangeFrame) => void
  ) => mocks.subscribe(onFrame)
}))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', async (original) => ({
  ...(await original<object>()),
  callRuntimeRpc: async () => ({ ok: true, result: {} })
}))

let profileDir: string
let partitions: RemoteServerPureClientPartitions
let cache: RemoteServerLayoutCache
let fanout: RemoteServerWindowFanout
let uninstall = (): void => {}
let seq = 0
const patches: PureClientDesktopOverlayPatch[] = []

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
  partitions.initialize(profileDir, { getLiveWindowKeys: () => [MAIN_WINDOW_KEY] })
  await partitions.ready()
  partitions.onPureClientActivated(ENV)
  cache = new RemoteServerLayoutCache(ENV)
  const layouts = {
    cacheFor: () => cache,
    shareForWindow: () => ({ kind: 'all' as const }),
    partitions
  }
  fanout = new RemoteServerWindowFanout(
    cache,
    layouts.shareForWindow,
    (_what, error) => {
      throw error
    },
    () => partitions.readDesktopOverlay(ENV)
  )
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
      resync: () => {
        stream.unsubscribe()
        stream = open()
      }
    }
  }
  patches.length = 0
  vi.stubGlobal('window', {
    api: {
      worktrees: {},
      session: {
        get: async () => partitions.readLastSeenSession(HOST) ?? getDefaultWorkspaceSession(),
        savePureClientDesktopOverlay: async (
          _env: string,
          patch: PureClientDesktopOverlayPatch
        ) => {
          patches.push(patch)
          applyRemoteDesktopOverlayPatch(layouts, ENV, MAIN_WINDOW_KEY, patch)
        },
        setPureClientFrozen: async (_env: string, frozen: boolean) =>
          partitions.setHandoverSettled(ENV, frozen, snapshotMapFromRemoteCache(cache))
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
  useAppStore.setState({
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
  uninstall = installServerLayoutFrames(useAppStore)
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
