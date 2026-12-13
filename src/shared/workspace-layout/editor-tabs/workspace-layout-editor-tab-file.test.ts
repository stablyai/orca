import { describe, expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../execution-host/execution-host'
import { ownedEditorFileId } from '../../workspace-session/workspace-session-pane-ownership'
import { emptyLayoutBeside } from '../invariants/workspace-layout-model-rules'
import type { LoadedWorkspaceLayout } from '../persistence/workspace-layout-load-types'
import { saveWorkspaceLayout } from '../persistence/workspace-layout-save'
import { saveWorkspaceFieldsForViewRecord } from '../persistence/workspace-layout-save-view-fields'
import type { LayoutEditorFile, WorkspaceLayout } from '../workspace-layout-model'
import {
  editorTabFile,
  editorTabNamesFile,
  editorTabShowsFile,
  holdsEditorFileId,
  keptAfterEditorClose
} from './workspace-layout-editor-tab-file'

type FileOwner = Pick<LayoutEditorFile, 'filePath' | 'runtimeEnvironmentId'>
type WorkspaceInput<F> = {
  worktreeId: string
  tabs: readonly { entityId: string }[]
  editorFiles?: readonly F[]
}

function legacyShowsFile(entityId: string, file: FileOwner, worktreeId: string): boolean {
  return (
    entityId === file.filePath ||
    entityId === ownedEditorFileId(file.filePath, worktreeId, file.runtimeEnvironmentId)
  )
}

function legacyTabFiles<F extends FileOwner>(workspace: WorkspaceInput<F>, entityId: string): F[] {
  const shown = (workspace.editorFiles ?? []).filter((file) =>
    legacyShowsFile(entityId, file, workspace.worktreeId)
  )
  if (shown.length < 2) {
    return shown
  }
  const ids = new Set(workspace.tabs.map((tab) => tab.entityId))
  const unclaimed = shown.filter(
    (file) =>
      !ids.has(ownedEditorFileId(file.filePath, workspace.worktreeId, file.runtimeEnvironmentId))
  )
  return unclaimed.length > 0 ? unclaimed : shown
}

function legacyKeptAfterClose<F extends FileOwner>(
  before: WorkspaceInput<F>,
  after: { tabs: readonly { entityId: string }[] },
  entityId: string
): (file: F) => boolean {
  const closed = new Set(legacyTabFiles(before, entityId))
  const shown = new Set(after.tabs.flatMap((tab) => legacyTabFiles(before, tab.entityId)))
  return (file) => !closed.has(file) || shown.has(file)
}

describe('workspace-layout-editor-tab-file indexed parity', () => {
  it('matches the legacy full scan across duplicates, encoded paths, owned IDs and edge cases', () => {
    const worktreeId = 'repo-1::/Users/dev/my project (v2):main'
    const sharedPath = '/Users/dev/my project (v2)/src/shared%20file #1.ts'
    const allClaimedPath = '/Users/dev/my project (v2)/src/both-claimed.ts'
    const winPath = 'C:\\Users\\dev\\repo\\file with spaces.ts'
    const unicodePath = '/Users/dev/repo/컴포넌트/index.tsx'
    const literalPrefixPath = 'editor:literal:path/file.ts'

    const fSharedLocal: FileOwner = { filePath: sharedPath }
    const fSharedEnvA: FileOwner = { filePath: sharedPath, runtimeEnvironmentId: 'env-a' }
    const fSharedEnvB: FileOwner = { filePath: sharedPath, runtimeEnvironmentId: 'env-b' }
    const fAllClaimedA: FileOwner = { filePath: allClaimedPath, runtimeEnvironmentId: 'env-a' }
    const fAllClaimedB: FileOwner = { filePath: allClaimedPath, runtimeEnvironmentId: 'env-b' }
    const fWin: FileOwner = { filePath: winPath }
    const fUnicode: FileOwner = { filePath: unicodePath, runtimeEnvironmentId: 'env:remote/1' }
    const fLiteralPrefix: FileOwner = { filePath: literalPrefixPath }
    // Pathological record whose bare filePath equals another file's ownedEditorFileId.
    const ownedOfWin = ownedEditorFileId(winPath, worktreeId, undefined)
    const fPathMatchesOwned: FileOwner = { filePath: ownedOfWin }

    const editorFiles = [
      fSharedEnvA,
      fSharedLocal,
      fSharedEnvB,
      fAllClaimedA,
      fAllClaimedB,
      fWin,
      fUnicode,
      fLiteralPrefix,
      fPathMatchesOwned
    ]

    const ownedSharedEnvA = ownedEditorFileId(sharedPath, worktreeId, 'env-a')
    const ownedSharedEnvB = ownedEditorFileId(sharedPath, worktreeId, 'env-b')
    const ownedAllClaimedA = ownedEditorFileId(allClaimedPath, worktreeId, 'env-a')
    const ownedAllClaimedB = ownedEditorFileId(allClaimedPath, worktreeId, 'env-b')
    const ownedUnicode = ownedEditorFileId(unicodePath, worktreeId, 'env:remote/1')
    const ownedLiteralPrefix = ownedEditorFileId(literalPrefixPath, worktreeId, undefined)

    const tabs = [
      { entityId: ownedSharedEnvA },
      { entityId: sharedPath },
      { entityId: ownedAllClaimedA },
      { entityId: ownedAllClaimedB },
      { entityId: allClaimedPath },
      { entityId: winPath },
      { entityId: ownedOfWin },
      { entityId: ownedUnicode },
      { entityId: literalPrefixPath },
      { entityId: ownedLiteralPrefix },
      { entityId: 'terminal-tab-1' },
      { entityId: 'browser-tab-1' }
    ]

    const workspace: WorkspaceInput<FileOwner> = { worktreeId, tabs, editorFiles }
    const probeIds = [
      ...tabs.map((tab) => tab.entityId),
      ownedSharedEnvB,
      unicodePath,
      '/not/open/anywhere.ts',
      ownedEditorFileId('/not/open/anywhere.ts', worktreeId, 'env-x'),
      'editor:malformed',
      ''
    ]

    for (const entityId of probeIds) {
      expect(holdsEditorFileId(workspace, entityId)).toBe(
        editorFiles.some((file) => legacyShowsFile(entityId, file, worktreeId))
      )
      const expectedFile = legacyTabFiles(workspace, entityId)[0]
      expect(editorTabFile(workspace, entityId)).toBe(expectedFile)

      for (const file of editorFiles) {
        expect(editorTabShowsFile(entityId, file, worktreeId)).toBe(
          legacyShowsFile(entityId, file, worktreeId)
        )
        expect(editorTabNamesFile(workspace, entityId, file)).toBe(expectedFile === file)
      }

      const after = { tabs: tabs.filter((tab) => tab.entityId !== entityId) }
      const expectedKept = editorFiles.filter(legacyKeptAfterClose(workspace, after, entityId))
      const actualKept = editorFiles.filter(keptAfterEditorClose(workspace, after, entityId))
      expect(actualKept).toEqual(expectedKept)
    }

    // Same editorFiles array checked under a different worktreeId must not reuse stale owned IDs.
    const otherWorktreeId = 'repo-2::/other/worktree'
    const otherWorkspace: WorkspaceInput<FileOwner> = {
      worktreeId: otherWorktreeId,
      tabs: [{ entityId: ownedEditorFileId(sharedPath, otherWorktreeId, 'env-a') }],
      editorFiles
    }
    expect(editorTabFile(otherWorkspace, ownedSharedEnvA)).toBeUndefined()
    expect(
      editorTabFile(otherWorkspace, ownedEditorFileId(sharedPath, otherWorktreeId, 'env-a'))
    ).toBe(fSharedEnvA)
  })

  it('preserves preview flags identically in saveWorkspaceLayout and saveWorkspaceFieldsForViewRecord', () => {
    const worktreeId = 'repo-1::/work/w1'
    const sharedPath = '/work/w1/shared.ts'
    const plainPath = '/work/w1/plain.ts'
    const ownedEnvA = ownedEditorFileId(sharedPath, worktreeId, 'env-a')

    const workspace: WorkspaceLayout = {
      worktreeId,
      groups: [{ id: 'grp-1', tabOrder: ['t-owned', 't-bare', 't-plain'] }],
      groupLayout: { type: 'leaf', groupId: 'grp-1' },
      tabs: [
        {
          id: 't-owned',
          kind: 'editor',
          entityId: ownedEnvA,
          createdAt: 1,
          customTitle: null,
          color: null,
          isPreview: true
        },
        {
          id: 't-bare',
          kind: 'editor',
          entityId: sharedPath,
          createdAt: 2,
          customTitle: null,
          color: null
        },
        {
          id: 't-plain',
          kind: 'editor',
          entityId: plainPath,
          createdAt: 3,
          customTitle: null,
          color: null,
          isPreview: true
        }
      ],
      editorFiles: [
        {
          filePath: sharedPath,
          relativePath: 'shared.ts',
          runtimeEnvironmentId: 'env-a',
          language: 'typescript'
        },
        {
          filePath: sharedPath,
          relativePath: 'shared.ts',
          runtimeEnvironmentId: 'env-b',
          language: 'typescript'
        },
        {
          filePath: plainPath,
          relativePath: 'plain.ts',
          language: 'typescript'
        }
      ]
    }

    const loaded: LoadedWorkspaceLayout = {
      ...emptyLayoutBeside(),
      layout: {
        hostId: LOCAL_EXECUTION_HOST_ID,
        workspaces: { [worktreeId]: workspace },
        records: {},
        legacy: { terminalRowOwners: {} }
      }
    }

    const fullSaved = saveWorkspaceLayout(loaded).openFilesByWorktree?.[worktreeId] ?? []
    const partialSaved =
      saveWorkspaceFieldsForViewRecord(
        [worktreeId],
        loaded,
        new Set(['openFilesByWorktree']),
        () => false
      ).openFilesByWorktree?.[worktreeId] ?? []

    // env-a (claimed by preview owned tab) and plain.ts (preview) stay preview; unclaimed env-b stays non-preview.
    expect(fullSaved.map((file) => file.isPreview === true)).toEqual([true, false, true])
    expect(partialSaved).toEqual(fullSaved)
  })

  it('skips encodeURIComponent during bare-path tab lookups and closes', () => {
    const worktreeId = 'repo-1::/Users/dev/project'
    const count = 100
    const editorFiles = Array.from({ length: count }, (_, i) => ({
      filePath: `/Users/dev/project/src/file-${i}.ts`
    }))
    const tabs = editorFiles.map((file) => ({ entityId: file.filePath }))
    const before = { worktreeId, tabs, editorFiles }
    const after = { tabs: tabs.slice(0, -1) }

    const originalEncode = globalThis.encodeURIComponent
    let encodeCalls = 0
    globalThis.encodeURIComponent = (value) => {
      encodeCalls++
      return originalEncode(value)
    }
    try {
      for (const tab of tabs) {
        expect(editorTabFile(before, tab.entityId)?.filePath).toBe(tab.entityId)
      }
      const kept = editorFiles.filter(
        keptAfterEditorClose(before, after, tabs[count - 1]!.entityId)
      )
      expect(kept).toHaveLength(count - 1)
      expect(encodeCalls).toBe(0)
    } finally {
      globalThis.encodeURIComponent = originalEncode
    }
  })
})
