// Perf contract (PR #63447 scale audit, layout-model #1): loadEditorFiles resolved every tab
// against every file via editorTabNamesFile (O(F²·T) — ~173 ms at 100 tabs). Indexing files once
// makes non-preview loads skip owned-id encoding and keeps all-preview loads linear O(F + T).

import { describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../execution-host/execution-host'
import { getDefaultWorkspaceSession } from '../../orca-profiles/constants'
import type * as PaneOwnership from '../../workspace-session/workspace-session-pane-ownership'
import type {
  PersistedOpenFile,
  WorkspaceSessionState
} from '../../workspace-session/workspace-session-state-types'
import type { Tab } from '../tab-groups/tab-types'
import { loadWorkspaceLayoutWithoutReport } from './workspace-layout-load'
import { nameBasedLoadContext } from './workspace-layout-minted-ids'

const counts = vi.hoisted(() => ({ ownedEditorFileId: 0 }))

vi.mock('../../workspace-session/workspace-session-pane-ownership', async (importOriginal) => {
  const actual = await importOriginal<typeof PaneOwnership>()
  return {
    ...actual,
    ownedEditorFileId: (...args: Parameters<typeof actual.ownedEditorFileId>) => {
      counts.ownedEditorFileId++
      return actual.ownedEditorFileId(...args)
    }
  }
})

const WORKTREE_ID = 'repo-1::/work/w1'
const TAB_COUNT = 100

function makeEditorSession(options: {
  previewTabs: boolean
  previewFiles: boolean
}): WorkspaceSessionState {
  const files: PersistedOpenFile[] = []
  const unified: Tab[] = []
  const tabOrder: string[] = []
  for (let i = 0; i < TAB_COUNT; i++) {
    const filePath = `/work/w1/src/file-${i}.ts`
    const tabId = `tab-${i}`
    files.push({
      filePath,
      relativePath: `src/file-${i}.ts`,
      worktreeId: WORKTREE_ID,
      language: 'typescript',
      ...(options.previewFiles ? { isPreview: true } : {})
    })
    unified.push({
      id: tabId,
      entityId: filePath,
      groupId: 'grp-1',
      worktreeId: WORKTREE_ID,
      contentType: 'editor',
      label: `file-${i}.ts`,
      customLabel: null,
      color: null,
      sortOrder: i,
      createdAt: 1,
      isPreview: options.previewTabs
    })
    tabOrder.push(tabId)
  }
  return {
    ...getDefaultWorkspaceSession(),
    openFilesByWorktree: { [WORKTREE_ID]: files },
    unifiedTabs: { [WORKTREE_ID]: unified },
    tabGroups: {
      [WORKTREE_ID]: [{ id: 'grp-1', worktreeId: WORKTREE_ID, activeTabId: tabOrder[0]!, tabOrder }]
    },
    tabGroupLayouts: { [WORKTREE_ID]: { type: 'leaf', groupId: 'grp-1' } }
  }
}

describe('loadEditorFiles scale contract (layout-model #1)', () => {
  it('stays linear in files and tabs at 100 editor tabs instead of cubic', () => {
    const nonPreviewSession = makeEditorSession({ previewTabs: false, previewFiles: false })
    counts.ownedEditorFileId = 0
    const loadedNonPreview = loadWorkspaceLayoutWithoutReport(
      LOCAL_EXECUTION_HOST_ID,
      nonPreviewSession,
      nameBasedLoadContext()
    )
    expect(loadedNonPreview.layout.workspaces[WORKTREE_ID]?.editorFiles).toHaveLength(TAB_COUNT)
    expect(counts.ownedEditorFileId).toBe(0)

    const previewSession = makeEditorSession({ previewTabs: true, previewFiles: false })
    counts.ownedEditorFileId = 0
    const loadedPreview = loadWorkspaceLayoutWithoutReport(
      LOCAL_EXECUTION_HOST_ID,
      previewSession,
      nameBasedLoadContext()
    )
    const ws = loadedPreview.layout.workspaces[WORKTREE_ID]!
    expect(ws.editorFiles).toHaveLength(TAB_COUNT)
    // Cubic regression would call ownedEditorFileId 990,000 times (F·(F-1)·T); linear calls it once per file.
    expect(counts.ownedEditorFileId).toBe(TAB_COUNT)
    expect(ws.tabs.every((tab) => tab.isPreview === undefined)).toBe(true)
  })

  it('resolves contested bare-path preview tabs to the unclaimed runtime record', async () => {
    const { ownedEditorFileId } =
      await import('../../workspace-session/workspace-session-pane-ownership')
    const sharedPath = '/work/w1/shared.ts'
    const claimedOwnedId = ownedEditorFileId(sharedPath, WORKTREE_ID, 'env-a')
    const session: WorkspaceSessionState = {
      ...getDefaultWorkspaceSession(),
      openFilesByWorktree: {
        [WORKTREE_ID]: [
          {
            filePath: sharedPath,
            relativePath: 'shared.ts',
            worktreeId: WORKTREE_ID,
            runtimeEnvironmentId: 'env-a',
            language: 'typescript',
            isPreview: true
          },
          {
            filePath: sharedPath,
            relativePath: 'shared.ts',
            worktreeId: WORKTREE_ID,
            runtimeEnvironmentId: 'env-b',
            language: 'typescript',
            isPreview: false
          }
        ]
      },
      unifiedTabs: {
        [WORKTREE_ID]: [
          {
            id: 'tab-owned',
            entityId: claimedOwnedId,
            groupId: 'grp-1',
            worktreeId: WORKTREE_ID,
            contentType: 'editor',
            label: 'shared.ts',
            customLabel: null,
            color: null,
            sortOrder: 0,
            createdAt: 1,
            isPreview: true
          },
          {
            id: 'tab-bare',
            entityId: sharedPath,
            groupId: 'grp-1',
            worktreeId: WORKTREE_ID,
            contentType: 'editor',
            label: 'shared.ts',
            customLabel: null,
            color: null,
            sortOrder: 1,
            createdAt: 1,
            isPreview: true
          }
        ]
      },
      tabGroups: {
        [WORKTREE_ID]: [
          {
            id: 'grp-1',
            worktreeId: WORKTREE_ID,
            activeTabId: 'tab-owned',
            tabOrder: ['tab-owned', 'tab-bare']
          }
        ]
      },
      tabGroupLayouts: { [WORKTREE_ID]: { type: 'leaf', groupId: 'grp-1' } }
    }
    const loaded = loadWorkspaceLayoutWithoutReport(
      LOCAL_EXECUTION_HOST_ID,
      session,
      nameBasedLoadContext()
    )
    const tabs = loaded.layout.workspaces[WORKTREE_ID]!.tabs
    // Owned-id tab keeps preview (its file has isPreview: true); bare-path tab resolves to unclaimed env-b (isPreview: false) and demotes.
    expect(tabs.find((t) => t.id === 'tab-owned')?.isPreview).toBe(true)
    expect(tabs.find((t) => t.id === 'tab-bare')?.isPreview).toBeUndefined()
  })
})
