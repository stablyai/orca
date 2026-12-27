import { describe, expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID, type ExecutionHostId } from '../execution-host/execution-host'
import type { WorkspaceSessionState } from '../workspace-session/workspace-session-state-types'
import { loadWorkspaceLayout } from './persistence/workspace-layout-load'
import { checkWorkspaceLayoutModelRules } from './invariants/workspace-layout-model-rules'
import { checkWorkspaceLayoutRules } from './invariants/workspace-layout-rules'
import { restoreSavedMarkdownPreviews } from './persistence/restore-saved-markdown-previews'
import { saveWorkspaceLayout } from './persistence/workspace-layout-save'
import { markdownPreviewFileId } from './editor-tabs/markdown-preview-file-id'
import { editorFileKey } from './editor-tabs/workspace-layout-editor-tab-file'
import {
  localDesktopSession,
  WORKSPACE_LAYOUT_PROFILES
} from './persistence/workspace-layout-profile.test-fixture'
import {
  addWorkspace,
  emptySession,
  GIT_KEY,
  leaf
} from './persistence/workspace-layout-session.test-fixture'

/** What reaches disk: the profile documents are JSON, so an undefined field is a missing one. */
const onDisk = (session: WorkspaceSessionState): unknown => JSON.parse(JSON.stringify(session))

function mintLeafIds(): () => string {
  let next = 0
  return () => `00000000-0000-4000-8000-${String(++next).padStart(12, '0')}`
}

function mintIds(): () => string {
  let next = 0
  return () => `minted-${++next}`
}

function roundTrip(hostId: ExecutionHostId, session: WorkspaceSessionState) {
  const loaded = loadWorkspaceLayout(hostId, session, {
    mintId: mintIds(),
    mintLeafId: mintLeafIds()
  })
  return { loaded, saved: saveWorkspaceLayout(loaded) }
}

const PROFILES = WORKSPACE_LAYOUT_PROFILES.map(
  (profile) => [profile.name, profile.hostId, profile.build] as const
)

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const child of Object.values(value)) {
      deepFreeze(child)
    }
  }
  return value
}

describe('workspace layout Loader and Serializer', () => {
  it.each(PROFILES)(
    '%s: save(load(stored)) writes exactly what was stored',
    (_name, hostId, build) => {
      const stored = deepFreeze(build())
      const before = structuredClone(stored)
      const { loaded, saved } = roundTrip(hostId, stored)
      expect(loaded.changes).toEqual([])
      expect(onDisk(saved)).toEqual(onDisk(stored))
      // The Loader never edits the Store's object (enforced by deepFreeze as well).
      expect(stored).toEqual(before)
    }
  )

  it.each(PROFILES)(
    '%s: the model obeys the structural rules the stored partition obeys',
    (_name, hostId, build) => {
      const stored = build()
      const { loaded } = roundTrip(hostId, stored)
      expect(checkWorkspaceLayoutRules([{ hostId, session: stored }])).toEqual([])
      expect(checkWorkspaceLayoutModelRules([loaded.layout])).toEqual([])
    }
  )

  it('restores a reused markdown preview with restricted access after its source tab closes', () => {
    const file = {
      worktreeId: GIT_KEY,
      filePath: '/shared/report.md',
      relativePath: '/shared/report.md',
      language: 'markdown'
    }
    const originalId = markdownPreviewFileId(file)
    const session = addWorkspace(emptySession(), GIT_KEY, [
      { id: 'group', tabs: [{ id: 'preview', entityId: originalId, kind: 'editor' }] }
    ])
    const worktrees = { rootOf: () => undefined, idAt: () => undefined }
    const initial = restoreSavedMarkdownPreviews(session, LOCAL_EXECUTION_HOST_ID, worktrees)
    const loaded = loadWorkspaceLayout(LOCAL_EXECUTION_HOST_ID, initial.session, {
      mintId: mintIds(),
      mintLeafId: mintLeafIds(),
      editorViewsOf: (key) => initial.views[key]
    })
    const preview = loaded.layout.workspaces[GIT_KEY]!.editorViews!.preview!
    preview.file.hostAuthorizedPath = true

    const frame = saveWorkspaceLayout(loaded, { keepEmptyGroups: true })
    expect(frame.unifiedTabs?.[GIT_KEY]?.[0]?.entityId).toBe(originalId)

    const saved = saveWorkspaceLayout(loaded)
    const restored = restoreSavedMarkdownPreviews(saved, LOCAL_EXECUTION_HOST_ID, worktrees)
    expect(restored.views[GIT_KEY]?.preview?.file).toMatchObject({
      filePath: file.filePath,
      relativePath: file.relativePath,
      hostAuthorizedPath: true
    })
  })

  it('keeps one record per tab and per-view state out of the model', () => {
    const { loaded } = roundTrip(LOCAL_EXECUTION_HOST_ID, localDesktopSession())
    const layoutJson = JSON.stringify(loaded.layout)
    for (const perView of [
      'activeTabId',
      'recentTabIds',
      'activeLeafId',
      'expandedLeafId',
      'lastFocusedAt',
      'dirtyDraftContent',
      'sortOrder'
    ]) {
      expect(layoutJson).not.toContain(`"${perView}"`)
    }
    const workspace = loaded.layout.workspaces['repo-1::/Users/dev/orca']!
    expect(workspace.tabs.map((tab) => [tab.id, tab.kind])).toEqual([
      ['tab-shell', 'terminal'],
      ['tab-agent', 'terminal'],
      ['editor:src/app.ts', 'editor'],
      ['browser-1', 'browser'],
      ['agent-session-1', 'agent-session'],
      ['tab-unbound', 'terminal']
    ])
    // tab-agent's terminal id is term-agent: its pane's data is keyed by leaf alone, and the
    // round trip above saved its pane records under the terminal id.
    expect(workspace.leaves?.[leaf(3)]).toMatchObject({
      incarnationId: 'inc-3',
      // The fixture's record is a quit capture: a running agent's resume record, not a sleep.
      resume: { agent: 'claude' }
    })
    expect(workspace.groups.map((group) => group.tabOrder)).toEqual([
      ['tab-shell', 'tab-agent', 'editor:src/app.ts'],
      ['browser-1', 'agent-session-1', 'tab-unbound']
    ])
    expect(loaded.desktopView.groups['repo-1::/Users/dev/orca']!['group-a']).toEqual({
      activeTabId: 'tab-agent',
      recentTabIds: ['tab-shell', 'tab-agent']
    })
    // Keyed as editorFileKey keys it: a layout-owner build keys by owned file id.
    expect(loaded.desktopView.editorDrafts['repo-1::/Users/dev/orca']).toEqual({
      [editorFileKey({ filePath: '/Users/dev/orca/src/app.ts' })]: {
        dirtyDraftContent: 'export {}\n',
        lastKnownDiskSignature: 'sig-1'
      }
    })
  })
})
