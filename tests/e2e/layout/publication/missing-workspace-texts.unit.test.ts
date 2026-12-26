// A scan leaves a workspace of this computer out for a moment: main and the window, joined as in the app.
import { toast } from 'sonner'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../src/shared/execution-host/execution-host'
import {
  getDefaultPersistedState,
  getDefaultWorkspaceSession
} from '../../../../src/shared/orca-profiles/constants'
import type { DetectedWorktreeListResult } from '../../../../src/shared/worktree/types'
import type { ReopenedText } from '../../../../src/shared/workspace-session/recovered-text'
import type { WorkspaceSessionState } from '../../../../src/shared/workspace-session/workspace-session-state-types'
import { windowViewRecordOf } from '../../../../src/shared/workspace-layout/persistence/window-view-record'
import { Store } from '../../../../src/main/persistence/loading-store/store'
import { dropWorkspacesTheListingInvalidates } from '../../../../src/main/persistence/restoring-sessions/invalid-workspace-layout-purge'
import { canForgetWaitingText } from '../../../../src/main/persistence/restoring-sessions/missing-workspace-unsaved-texts'
import { windowViewPatchForMain } from '../../../../src/main/persistence/window-save-view'
import { getLocalWorktreeCatalogVersion } from '../../../../src/main/workspaces/catalog/local-worktree-scan-generation'
import { WorkspaceLayoutStream } from '../../../../src/main/runtime/terminal/surface/workspace-layout-stream'
import { onOwnershipItemGone } from '../../../../src/main/persistence/window-ownership-item-gone'
import { WindowOwnershipService } from '../../../../src/main/runtime/window-ownership/window-ownership'
import { createNoopWindowOwnershipPorts } from '../../../../src/main/runtime/window-ownership/window-ownership-validation'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf
} from '../../../../src/shared/window-ownership/window-claims'
import { wt } from '../../../../src/shared/window-ownership/window-ownership.test-fixture'
import {
  currentWindowKey,
  setWindowOwnershipSnapshot
} from '@/lib/workspace/ownership/window-ownership-client'
import { recoverStrandedEditorDrafts } from '@/components/editor/model-lifetime/retention/stranded-editor-draft-recovery'
import { buildWorkspaceSessionPayload } from '@/lib/workspace/persistence/workspace-session'
import { openWorkspaceLayoutFrameSync } from '@/runtime/workspace-layout/frames/workspace-layout-frame-sync'
import { mergeFetchedWorktrees } from '@/store/slices/worktrees/listing/fetched-worktree-merge'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { registerSessionWriteFlush } from '@/lib/workspace/persistence/open-draft-save'
import { registerPendingEditorFlush } from '@/store/slices/editor/buffers/editor-pending-flush'
import { useAppStore } from '@/store/index'

const created = vi.hoisted((): string[] => [])
/** Main's answers to the window wait for this. */
const mainAnswers = vi.hoisted(() => ({ open: Promise.resolve() }))
vi.mock('@/lib/editor/file-operations/create-untitled-markdown', () => ({
  createUntitledMarkdownFile: async (path: string, worktreeId: string) => {
    created.push(worktreeId)
    const relativePath = `recovered-${created.length}.md`
    const filePath = `${path}/${relativePath}`
    return { filePath, relativePath, worktreeId, language: 'markdown', mode: 'edit' }
  }
}))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', async (original) => ({
  ...(await original<object>()),
  callRuntimeRpc: async () => {
    await mainAnswers.open
    return { ok: true, result: {} }
  }
}))
vi.mock('@/runtime/workspace-layout/frames/runtime-layout-client', () => ({
  subscribeRuntimeLayout: () => ({ close() {} })
}))

const [HERE, AWAY] = ['repo::/here', 'repo::/away']
const FILE = '/away/a.txt'
const repo = { id: 'repo', path: '/here', displayName: 'repo', badgeColor: '#000', addedAt: 1 }
const row = (id: string) =>
  makeWorktree({ id, repoId: 'repo', path: id.slice('repo::'.length), hostId: 'local' })

let profileDir: string
let store: Store
let stream: WorkspaceLayoutStream

const scanOf = (...ids: string[]): DetectedWorktreeListResult => ({
  repoId: 'repo',
  repoKind: 'git',
  authoritative: true,
  source: 'git',
  catalogVersion: getLocalWorktreeCatalogVersion('repo'),
  worktrees: ids.map((id) => ({
    ...row(id),
    ownership: 'orca-managed',
    selectedCheckout: false,
    visible: true
  }))
})

async function framesArrive(): Promise<void> {
  await stream.replyAfterCommit(async () => ({}))
  await vi.dynamicImportSettled()
}

const mainScans = async (...ids: string[]) => {
  dropWorkspacesTheListingInvalidates(store, scanOf(...ids))
  await framesArrive()
}

async function windowLists(...ids: string[]): Promise<void> {
  const { setState, getState } = useAppStore
  mergeFetchedWorktrees(setState, getState, {
    repoId: 'repo',
    hostId: 'local',
    ownerWasMissingAtStart: false,
    requestStartedWorktrees: getState().worktreesByRepo.repo,
    refresh: { status: 'admitted', executionHostId: 'local', result: scanOf(...ids) }
  })
  await vi.dynamicImportSettled()
}

const savedTexts = () => {
  const view = windowViewRecordOf(
    LOCAL_EXECUTION_HOST_ID,
    buildWorkspaceSessionPayload(useAppStore.getState()),
    [HERE, AWAY]
  )
  const session = store.getWorkspaceSession()
  const { patch } = windowViewPatchForMain(session, {}, LOCAL_EXECUTION_HOST_ID, view)
  store.parts.sessionSnapshots.setWorkspaceSession({ ...session, ...patch })
  return store
    .getWorkspaceSession()
    .openFilesByWorktree?.[AWAY]?.map(({ dirtyDraftContent }) => dirtyDraftContent)
}

const shownTexts = () => {
  const { openFiles, editorDrafts } = useAppStore.getState()
  return openFiles.flatMap(({ id }) => editorDrafts[id] ?? [])
}

function tabOf(filePath: string, relativePath: string): Partial<WorkspaceSessionState> {
  return {
    unifiedTabs: {
      [AWAY]: [
        {
          id: 'tab',
          entityId: filePath,
          groupId: 'group',
          worktreeId: AWAY,
          contentType: 'editor',
          label: relativePath,
          customLabel: null,
          color: null,
          sortOrder: 0,
          createdAt: 1
        }
      ]
    },
    tabGroups: {
      [AWAY]: [{ id: 'group', worktreeId: AWAY, activeTabId: 'tab', tabOrder: ['tab'] }]
    },
    tabGroupLayouts: { [AWAY]: { type: 'leaf', groupId: 'group' } }
  }
}

/** The window shows the file with `saved` as main has it, then the user types. */
async function typeAfterSave(
  saved: string | undefined,
  second?: Awaited<ReturnType<typeof popOut>> | null
): Promise<void> {
  const state = getDefaultPersistedState(profileDir)
  state.repos = [repo]
  state.workspaceSession = {
    ...getDefaultWorkspaceSession(),
    openFilesByWorktree: {
      [AWAY]: [
        {
          filePath: FILE,
          relativePath: 'a.txt',
          worktreeId: AWAY,
          language: 'plaintext',
          dirtyDraftContent: saved
        }
      ]
    },
    ...tabOf(FILE, 'a.txt')
  }
  const authority = { readSerializedState: () => undefined, writeSerializedState: () => {} }
  store = new Store({
    dataFile: join(profileDir, 'orca-state.json'),
    profileStateAuthority: authority,
    initialAuthorityState: { authority, takeParsedState: () => state },
    skipLayoutOwnerLoadRepairs: true
  })
  stream = new WorkspaceLayoutStream({
    store: () => store,
    homeHostId: () => LOCAL_EXECUTION_HOST_ID,
    liveTitle: () => null
  })
  useAppStore.setState({
    repos: [repo],
    worktreesByRepo: { repo: [row(HERE), row(AWAY)] },
    groupsByWorktree: { [AWAY]: [] },
    activeWorktreeId: HERE,
    activeWorkspaceExecutionHostId: 'local',
    workspaceSessionReady: true,
    hydrationSucceeded: true
  })
  await windowLists(HERE, AWAY)
  const frames = openWorkspaceLayoutFrameSync(useAppStore)
  onTestFinished(() => frames.close())
  frames.start()
  const sub = stream.subscribeForWindow({
    windowKey: currentWindowKey(),
    shareOf: second?.shareOf ?? (() => ({ kind: 'all' })),
    onEvent: (event) => frames.receive(event)
  })
  onTestFinished(sub.unsubscribe)
  second?.watchMainWindow()
  frames.receive({ type: 'snapshot', epoch: sub.epoch, seq: sub.seq, workspaces: sub.snapshot })
  recoverStrandedEditorDrafts()
  await framesArrive()
  expect(shownTexts()).toEqual(saved === undefined ? [] : [saved])
  useAppStore.getState().setEditorDraft(FILE, 'typed later')
  useAppStore.getState().markFileDirty(FILE, true)
}

/** This window becomes the second one, holding `workspaceKey`; main's own registry says who holds what. */
async function popOut(workspaceKey: string) {
  const ownership = new WindowOwnershipService()
  const ports = createNoopWindowOwnershipPorts()
  ownership.setPorts({
    ...ports,
    windows: {
      ...ports.windows,
      isLive: () => true,
      isReady: () => true,
      openWindow: () => true,
      waitUntilReady: async () => true
    },
    catalog: {
      ...ports.catalog,
      findWorkspaceRow: () => ({ exists: true, isArchived: false }),
      getMembershipInput: () => ({ rows: [wt(HERE, 'repo'), wt(AWAY, 'repo')] })
    }
  })
  const claimed = await ownership.claim(
    { kind: 'workspace', hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey },
    'new-window',
    { cause: 'user' }
  )
  if (!claimed.ok) {
    throw new Error('expected the claim to succeed')
  }
  onTestFinished(onOwnershipItemGone(ownership.itemGone))
  vi.stubGlobal('window', {
    ...window,
    api: { ...window.api, ownership: { windowKey: claimed.windowKey, windowKind: 'workspace' } }
  })
  setWindowOwnershipSnapshot(ownership.claimsSnapshot(), { hydrated: true })
  onTestFinished(() => setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} }))
  const shareFor = (windowKey: string) => (key: string) =>
    ownership.shareOf(windowKey, workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, key))
  const mainWindowFrames: unknown[] = []
  return {
    shareOf: shareFor(claimed.windowKey),
    watchMainWindow: () => {
      const { unsubscribe } = stream.subscribeForWindow({
        windowKey: MAIN_WINDOW_KEY,
        shareOf: shareFor(MAIN_WINDOW_KEY),
        onEvent: (event) => mainWindowFrames.push(event)
      })
      onTestFinished(unsubscribe)
    },
    mainWindowFrames,
    owner: () =>
      ownership.ownerOf(workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, workspaceKey)) ===
      claimed.windowKey
        ? 'second'
        : 'main'
  }
}

/** Main's answer to the window's open. */
function addTabInMain(filePath: string): void {
  const relativePath = filePath.slice('/away/'.length)
  const session = store.getWorkspaceSession()
  store.parts.sessionSnapshots.setWorkspaceSession({
    ...session,
    openFilesByWorktree: {
      ...session.openFilesByWorktree,
      [AWAY]: [
        ...(session.openFilesByWorktree?.[AWAY] ?? []),
        { filePath, relativePath, worktreeId: AWAY, language: 'markdown' }
      ]
    },
    ...tabOf(filePath, relativePath)
  })
}

beforeEach(() => {
  created.length = 0
  registerSessionWriteFlush(async () => void savedTexts())
  profileDir = mkdtempSync(join(tmpdir(), 'missing-window-texts-'))
  installFakeAppEnvironment({ getPath: () => profileDir })
  vi.stubGlobal('window', {
    api: { session: { flush: async () => {} }, worktrees: {}, fs: {} },
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => true
  })
  vi.spyOn(toast, 'warning').mockReturnValue('notice')
  vi.spyOn(toast, 'dismiss').mockReturnValue('notice')
})
afterEach(async () => {
  vi.mocked(toast.warning).mock.calls.forEach(([, options]) =>
    options?.onDismiss?.({ id: 'notice' })
  )
  await store.freezeWritesAsync()
  useAppStore.setState(useAppStore.getInitialState(), true)
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  rmSync(profileDir, { recursive: true, force: true })
})

it.each([
  ['main', 'typed'],
  ['main', undefined],
  ['the window', 'typed'],
  ['the window', undefined]
])(
  'opens the latest text once when the workspace is back, dropped by %s first with %s saved',
  async (first, saved) => {
    await typeAfterSave(saved)
    if (first === 'main') {
      await mainScans(HERE)
      await windowLists(HERE)
    } else {
      dropWorkspacesTheListingInvalidates(store, scanOf(HERE))
      await windowLists(HERE)
      await framesArrive()
    }
    await vi.waitFor(() => expect(toast.warning).toHaveBeenCalledOnce())
    expect(savedTexts()).toEqual(['typed later'])
    expect(created).toEqual([])

    await mainScans(HERE, AWAY)
    await windowLists(HERE, AWAY)
    await vi.waitFor(() => expect(toast.dismiss).toHaveBeenCalledWith('notice'))
    await windowLists(HERE, AWAY)
    expect(created).toEqual([AWAY])
    expect(shownTexts()).toEqual(['typed later'])
    expect(savedTexts()).toEqual([undefined])
  }
)

it('opens the text again when the window never saw the workspace missing', async () => {
  await typeAfterSave('typed')
  await mainScans(HERE)
  expect(created).toEqual([])
  await windowLists(HERE, AWAY)
  await vi.waitFor(() => expect(toast.dismiss).toHaveBeenCalledWith('notice'))
  expect(created).toEqual([AWAY])
  expect(shownTexts()).toEqual(['typed later'])
})

it.each(['before', 'after'])(
  'saves a first text when two scans leave the workspace out %s the window hears of it',
  async (order) => {
    await typeAfterSave(undefined)
    dropWorkspacesTheListingInvalidates(store, scanOf(HERE))
    if (order === 'after') {
      await framesArrive()
    }
    await mainScans(HERE)
    await windowLists(HERE)
    await vi.waitFor(() => expect(toast.warning).toHaveBeenCalledOnce())
    expect(savedTexts()).toEqual(['typed later'])
  }
)

it.each(['in one window', 'with a second window holding the workspace'])(
  'keeps the recovered file open while main still has the waiting copy, %s',
  async (windows) => {
    let save = (): void => {}
    const saved = new Promise<void>((resolve) => (save = resolve))
    registerSessionWriteFlush(async () => {
      await saved
      savedTexts()
    })
    const second = windows === 'in one window' ? null : await popOut(AWAY)
    await typeAfterSave('typed', second)
    savedTexts()
    await mainScans(HERE)
    await windowLists(HERE)
    await vi.waitFor(() => expect(toast.warning).toHaveBeenCalledOnce())
    await mainScans(HERE, AWAY)
    await windowLists(HERE, AWAY)
    await vi.waitFor(() => expect(created).toEqual([AWAY]))
    addTabInMain('/away/recovered-1.md')
    await framesArrive()
    save()
    await windowLists(HERE, AWAY)
    expect(shownTexts()).toEqual(['typed later'])
    expect(toast.warning).toHaveBeenCalledOnce()
    expect(created).toEqual([AWAY])
    await vi.waitFor(() => expect(useAppStore.getState().strandedEditorDrafts).toEqual({}))
    // The main window neither gets the workspace nor sees any of its texts.
    expect(second?.owner() ?? 'second').toBe('second')
    expect(JSON.stringify(second?.mainWindowFrames ?? [])).not.toContain('typed')
  }
)

it('offers no second notice when a frame comes before main answers the open of the recovered file', async () => {
  await typeAfterSave('typed')
  savedTexts()
  await mainScans(HERE)
  await windowLists(HERE)
  await vi.waitFor(() => expect(toast.warning).toHaveBeenCalledOnce())
  let answer = (): void => {}
  mainAnswers.open = new Promise<void>((resolve) => (answer = resolve))
  onTestFinished(() => answer())
  await mainScans(HERE, AWAY)
  await windowLists(HERE, AWAY)
  await vi.waitFor(() => expect(shownTexts()).toEqual(['typed later']))
  const session = store.getWorkspaceSession()
  const [waiting] = session.openFilesByWorktree![AWAY]!
  const other = { ...waiting!, filePath: '/away/b.txt', relativePath: 'b.txt' }
  store.parts.sessionSnapshots.setWorkspaceSession({
    ...session,
    openFilesByWorktree: { ...session.openFilesByWorktree, [AWAY]: [waiting!, other] }
  })
  await framesArrive()
  expect(toast.warning).toHaveBeenCalledOnce()
  expect(shownTexts()).toEqual(['typed later'])
})

it('opens the last typing too, which the editor still held when main dropped the workspace', async () => {
  await typeAfterSave('typed')
  onTestFinished(
    registerPendingEditorFlush(FILE, () =>
      useAppStore.getState().setEditorDraft(FILE, 'typed last')
    )
  )
  await mainScans(HERE)
  await windowLists(HERE)
  await mainScans(HERE, AWAY)
  await windowLists(HERE, AWAY)
  await vi.waitFor(() => expect(shownTexts()).toEqual(['typed last']))
})

it('keeps a waiting text its own tab shows when that tab closes before main let go of the copy', async () => {
  const forgetRecoveredTexts = vi
    .fn(async (texts: ReopenedText[]) => {
      const partitions = [{ session: store.getWorkspaceSession(), isFenced: false }]
      const forgettable = texts.map((text) => canForgetWaitingText(partitions, text))
      store.parts.sessionSnapshots.retireRecoveredTexts(
        texts.filter((_, index) => forgettable[index]),
        LOCAL_EXECUTION_HOST_ID
      )
      return forgettable
    })
    .mockRejectedValueOnce(new Error('main is busy'))
  Object.assign(window.api.session, { forgetRecoveredTexts })
  await typeAfterSave('typed')
  savedTexts()
  vi.useFakeTimers({ toFake: ['setTimeout'] })
  onTestFinished(() => void vi.useRealTimers())
  useAppStore.setState({
    strandedEditorDrafts: {
      [AWAY]: [
        {
          filePath: FILE,
          relativePath: 'a.txt',
          worktreeId: AWAY,
          language: 'plaintext',
          dirtyDraftContent: 'typed later'
        }
      ]
    }
  })
  await vi.waitFor(() => expect(forgetRecoveredTexts).toHaveBeenCalledOnce())
  await mainScans(HERE)
  await windowLists(HERE)
  await vi.advanceTimersByTimeAsync(60_000)
  await mainScans(HERE, AWAY)
  await windowLists(HERE, AWAY)
  await vi.advanceTimersByTimeAsync(60_000)
  expect(shownTexts()).toContain('typed later')
})
