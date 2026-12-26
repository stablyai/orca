// A text recovered while its workspace is still away: main's own saved state across two restarts of the window.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../src/shared/execution-host/execution-host'
import {
  getDefaultPersistedState,
  getDefaultWorkspaceSession
} from '../../../../src/shared/orca-profiles/constants'
import { MAIN_WINDOW_KEY } from '../../../../src/shared/window-ownership/window-claims'
import type { ReopenedText } from '../../../../src/shared/workspace-session/recovered-text'
import { applyWorkspaceSessionEntriesPatch } from '../../../../src/shared/workspace-session/workspace-session-entries-patch'
import type { WorkspaceSessionPatch } from '../../../../src/shared/workspace-session/workspace-session-state-types'
import type { WindowViewRecord } from '../../../../src/shared/workspace-layout/persistence/window-view-record'
import { registerSessionReadAndFlushHandlers } from '../../../../src/main/ipc/session-write-trace'
import { Store } from '../../../../src/main/persistence/loading-store/store'
import { windowViewPatchForMain } from '../../../../src/main/persistence/window-save-view'
import { OrcaRuntimeService } from '../../../../src/main/runtime/orca-runtime'
import { recoverStrandedEditorDrafts } from '@/components/editor/model-lifetime/retention/stranded-editor-draft-recovery'
import { forgetWindowLayoutCopies } from '@/lib/workspace/persistence/main-owned-session-saves'
import { registerSessionWriteFlush } from '@/lib/workspace/persistence/open-draft-save'
import {
  registerSessionWriteBaselineRunner,
  seedHydratedMainOwnedSessionBaselines
} from '@/lib/workspace/persistence/window-layout-copy-state'
import { windowAcknowledgedSessionEntries } from '@/lib/workspace/persistence/workspace-session-acknowledged-entries'
import type { SessionApi } from '@/lib/workspace/persistence/workspace-session-host-persistence'
import { subscribeWorkspaceSessionHostWrites } from '@/lib/workspace/persistence/workspace-session-host-write-subscriber'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { useAppStore } from '@/store/index'

const created = vi.hoisted((): string[] => [])
/** Main's own tab of the new file; without it main keeps none of its text. */
const layout = vi.hoisted(() => ({ addTab: (_filePath: string): void => {} }))
vi.mock('@/lib/editor/file-operations/create-untitled-markdown', () => ({
  createUntitledMarkdownFile: async (path: string, worktreeId: string) => {
    created.push(worktreeId)
    const relativePath = `recovered-${created.length}.md`
    const filePath = `${path}/${relativePath}`
    layout.addTab(filePath)
    return { filePath, relativePath, worktreeId, language: 'markdown', mode: 'edit' }
  }
}))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', async (original) => ({
  ...(await original<object>()),
  callRuntimeRpc: async () => ({ ok: true, result: {} })
}))

const HERE = 'repo::/here'
const SSH: ExecutionHostId = 'ssh:box'
const AWAY = { local: 'repo::/away', [SSH]: 'far::/away' }
const repo = { id: 'repo', path: '/here', displayName: 'repo', badgeColor: '#000', addedAt: 1 }
const farRepo = { ...repo, id: 'far', path: '/far', executionHostId: SSH, connectionId: 'box' }
const missingText = (worktreeId: string) => ({
  ...getDefaultWorkspaceSession(),
  openFilesByWorktree: {
    [worktreeId]: [
      {
        filePath: '/away/a.txt',
        relativePath: 'a.txt',
        worktreeId,
        language: 'plaintext',
        dirtyDraftContent: 'typed',
        fromProjectMove: true as const,
        workspaceMissing: true as const
      }
    ]
  }
})

let profileDir: string
let store: Store
let diskFails: boolean
let mainLocked: boolean
let openStore: (hostId: 'local' | typeof SSH) => void
let stopWindow = (): void => {}
let flushNow = async (): Promise<void> => {}

const waitingTexts = () =>
  [LOCAL_EXECUTION_HOST_ID, SSH].flatMap((hostId) =>
    Object.entries(store.getWorkspaceSession(hostId).openFilesByWorktree ?? {}).flatMap(
      ([key, files]) => (key === HERE ? [] : files.map((file) => file.dirtyDraftContent))
    )
  )

function addTabInMain(filePath: string): void {
  const relativePath = filePath.slice('/here/'.length)
  const { openFilesByWorktree } = store.getWorkspaceSession()
  store.parts.sessionSnapshots.patchWorkspaceSession({
    openFilesByWorktree: {
      ...openFilesByWorktree,
      [HERE]: [{ filePath, relativePath, worktreeId: HERE, language: 'markdown' }]
    },
    unifiedTabs: {
      [HERE]: [
        {
          id: 'tab',
          entityId: filePath,
          groupId: 'group',
          worktreeId: HERE,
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
      [HERE]: [{ id: 'group', worktreeId: HERE, activeTabId: 'tab', tabOrder: ['tab'] }]
    },
    tabGroupLayouts: { [HERE]: { type: 'leaf', groupId: 'group' } }
  })
}

function saveView(
  patch: WorkspaceSessionPatch,
  hostId: string | null | undefined,
  view: WindowViewRecord | undefined
): void {
  const stored = store.getWorkspaceSession(hostId)
  const saved = windowViewPatchForMain(stored, patch, hostId, view)
  store.parts.sessionSnapshots.patchWorkspaceSession(saved.patch, hostId)
}

const api: SessionApi = {
  get: async (hostId) => store.getWorkspaceSession(hostId),
  patch: async (patch, hostId, view) => saveView(patch, hostId, view),
  patchEntries: async (patch, hostId, view) => {
    const full = applyWorkspaceSessionEntriesPatch(store.getWorkspaceSession(hostId), patch)
    saveView(full, hostId, view)
    return { status: 'applied' }
  }
}

/** A new window reads main's saved sessions; saving starts with `startSaving`. */
function restartWindow(): void {
  stopWindow()
  windowAcknowledgedSessionEntries.forget()
  forgetWindowLayoutCopies()
  useAppStore.setState(
    {
      ...useAppStore.getInitialState(),
      repos: [repo, farRepo],
      worktreesByRepo: {
        repo: [makeWorktree({ id: HERE, repoId: 'repo', path: '/here', hostId: 'local' })],
        // Bare, so no other workspace of its project can take the text.
        far: [
          makeWorktree({ id: 'far::/far', repoId: 'far', path: '/far', hostId: SSH, isBare: true })
        ]
      },
      activeWorktreeId: HERE,
      activeWorkspaceExecutionHostId: 'local',
      workspaceSessionReady: true
    },
    true
  )
  stopWindow = subscribeWorkspaceSessionHostWrites({
    store: useAppStore,
    api,
    acknowledged: windowAcknowledgedSessionEntries,
    onReady: (controls) => {
      flushNow = controls.flushNow
      registerSessionWriteFlush(controls.flushNowOrThrow)
      registerSessionWriteBaselineRunner(controls)
    }
  })
  const local = store.getWorkspaceSession()
  const ssh = store.getWorkspaceSession(SSH)
  useAppStore.getState().hydrateEditorSession({
    ...local,
    openFilesByWorktree: { ...local.openFilesByWorktree, ...ssh.openFilesByWorktree }
  })
  seedHydratedMainOwnedSessionBaselines({ [LOCAL_EXECUTION_HOST_ID]: local, [SSH]: ssh })
}

beforeEach(() => {
  created.length = 0
  diskFails = false
  mainLocked = false
  layout.addTab = addTabInMain
  profileDir = mkdtempSync(join(tmpdir(), 'recovered-texts-'))
  installFakeAppEnvironment({ getPath: () => profileDir })
  const handlers = new Map<string, (...args: unknown[]) => unknown>()
  const invoke = async (channel: string, args: unknown) => handlers.get(channel)?.({}, args)
  vi.stubGlobal('window', {
    api: {
      ownership: { windowKey: MAIN_WINDOW_KEY, windowKind: 'main' },
      session: {
        flush: async () => {
          if (diskFails) {
            throw new Error('disk full')
          }
          await store.flushPendingOrThrowAsync({ trackedOnly: true })
        },
        forgetRecoveredTexts: (texts: readonly ReopenedText[]) =>
          invoke('session:forget-recovered-texts', texts)
      },
      worktrees: {},
      fs: {}
    },
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => true
  })
  openStore = (hostId) => {
    const state = getDefaultPersistedState(profileDir)
    state.repos = [repo, farRepo]
    if (hostId === 'local') {
      state.workspaceSession = missingText(AWAY.local)
    } else {
      state.workspaceSessionsByHostId = { [SSH]: missingText(AWAY[SSH]) }
    }
    const authority = { readSerializedState: () => undefined, writeSerializedState: () => {} }
    store = new Store({
      dataFile: join(profileDir, 'orca-state.json'),
      profileStateAuthority: authority,
      initialAuthorityState: { authority, takeParsedState: () => state },
      skipLayoutOwnerLoadRepairs: true
    })
    const runtime = new OrcaRuntimeService(store)
    vi.spyOn(runtime.remoteServerLayouts!, 'isRuntimePartitionFrozen').mockImplementation(
      () => mainLocked
    )
    registerSessionReadAndFlushHandlers(store, runtime, () => {}, {
      handle: (channel: string, handler: (...args: never[]) => unknown) =>
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the test calls each channel with its own arguments
        void handlers.set(channel, handler as (...args: unknown[]) => unknown)
    })
  }
})

afterEach(async () => {
  stopWindow()
  registerSessionWriteBaselineRunner(null)
  windowAcknowledgedSessionEntries.forget()
  forgetWindowLayoutCopies()
  await store.freezeWritesAsync()
  useAppStore.setState(useAppStore.getInitialState(), true)
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  rmSync(profileDir, { recursive: true, force: true })
})

it.each([
  ['local', 'before'],
  ['local', 'after'],
  [SSH, 'before'],
  [SSH, 'after']
] as const)(
  'opens a text of a missing %s workspace at one start only, recovered %s the first save',
  async (hostId, order) => {
    openStore(hostId)
    restartWindow()
    expect(waitingTexts()).toEqual(['typed'])
    if (order === 'before') {
      recoverStrandedEditorDrafts()
      await vi.waitFor(() => expect(created).toEqual([HERE]))
      expect(waitingTexts()).toEqual(['typed'])
      useAppStore.getState().setHydrationSucceeded(true)
    } else {
      useAppStore.getState().setHydrationSucceeded(true)
      await flushNow()
      recoverStrandedEditorDrafts()
    }
    await vi.waitFor(() => expect(waitingTexts()).toEqual([]))

    for (let start = 0; start < 2; start++) {
      restartWindow()
      expect(useAppStore.getState().strandedEditorDrafts).toEqual({})
      recoverStrandedEditorDrafts()
      useAppStore.getState().setHydrationSucceeded(true)
      await flushNow()
    }
    expect(created).toEqual([HERE])
    expect(Object.values(useAppStore.getState().editorDrafts)).toEqual(['typed'])
  }
)

it.each(['the disk is full', 'main is locked'])(
  'keeps the waiting copy while %s, and lets go of it later',
  async (reason) => {
    vi.spyOn(console, 'warn').mockReturnValue()
    openStore('local')
    restartWindow()
    diskFails = reason === 'the disk is full'
    mainLocked = !diskFails
    useAppStore.getState().setHydrationSucceeded(true)
    recoverStrandedEditorDrafts()
    await vi.waitFor(() => expect(console.warn).toHaveBeenCalled())
    expect(created).toEqual([HERE])
    expect(waitingTexts()).toEqual(['typed'])
    diskFails = false
    mainLocked = false
    await vi.waitFor(() => expect(waitingTexts()).toEqual([]), { timeout: 5_000 })
    expect(created).toEqual([HERE])
  }
)

// Last: this window's module still counts the text as reopened, which only a real restart forgets.
it('keeps a text that main did not store in its new file, also across a restart', async () => {
  vi.spyOn(console, 'warn').mockReturnValue()
  layout.addTab = () => {}
  const timers = vi.spyOn(globalThis, 'setTimeout')
  openStore('local')
  restartWindow()
  useAppStore.getState().setHydrationSucceeded(true)
  recoverStrandedEditorDrafts()
  await vi.waitFor(() => expect(console.warn).toHaveBeenCalled())
  expect(created).toEqual([HERE])
  expect(waitingTexts()).toEqual(['typed'])
  // A restart ends the window's next try too.
  const nextTry = timers.mock.calls.findIndex(([, delayMs]) => delayMs === 2_000)
  expect(nextTry).not.toBe(-1)
  clearTimeout(timers.mock.results[nextTry]!.value)
  restartWindow()
  expect(useAppStore.getState().strandedEditorDrafts).toMatchObject({
    [AWAY.local]: [{ dirtyDraftContent: 'typed' }]
  })
  expect(waitingTexts()).toEqual(['typed'])
})
