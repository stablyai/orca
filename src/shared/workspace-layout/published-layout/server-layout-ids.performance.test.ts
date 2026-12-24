// Perf contract (PR #67578, STA-27690): serverLayoutForDesktop must pre-index editor files once per frame
// instead of rescanning and re-encoding every file per editor tab.

import { describe, expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../execution-host/execution-host'
import { ownedEditorFileId } from '../../workspace-session/workspace-session-pane-ownership'
import type { PublishedWorkspaceLayout } from './workspace-layout-published'
import { serverLayoutForDesktop } from './server-layout-ids'

describe('server-layout-ids scale contract (STA-27690)', () => {
  it('scales linearly in encodeURIComponent calls for 100 editor files', () => {
    const worktreeId = 'repo-1::/Users/dev/project'
    const envId = 'env-paired-1'
    const count = 100
    const editorFiles = Array.from({ length: count }, (_, i) => ({
      filePath: `/Users/dev/project/src/file-${i}.ts`,
      relativePath: `src/file-${i}.ts`,
      language: 'typescript'
    }))

    const makeLayout = (mode: 'owned' | 'bare'): PublishedWorkspaceLayout => ({
      worktreeId,
      groups: [{ id: 'grp-1', tabIds: editorFiles.map((_, i) => `t-${i}`) }],
      groupLayout: { type: 'leaf', groupId: 'grp-1' },
      tabs: editorFiles.map((file, i) => ({
        id: `t-${i}`,
        kind: 'editor',
        entityId:
          mode === 'owned'
            ? ownedEditorFileId(file.filePath, worktreeId, undefined)
            : file.filePath,
        executionHostId: LOCAL_EXECUTION_HOST_ID,
        createdAt: i,
        customTitle: null,
        color: null
      })),
      editorFiles,
      browserTabs: []
    })

    const ownedLayout = makeLayout('owned')
    const bareLayout = makeLayout('bare')

    const originalEncode = globalThis.encodeURIComponent
    let encodeCalls = 0
    globalThis.encodeURIComponent = (value) => {
      encodeCalls++
      return originalEncode(value)
    }
    try {
      // Bare paths: 1 host id encode + 0 index encodes + 1 output ownedEditorFileId (3 encodes) per tab.
      serverLayoutForDesktop(bareLayout, envId)
      expect(encodeCalls).toBe(count * 3 + 1)

      // Owned IDs: 1 host id encode + 1 index build (count * 3) + 1 output ownedEditorFileId per tab (count * 3).
      encodeCalls = 0
      serverLayoutForDesktop(ownedLayout, envId)
      expect(encodeCalls).toBe(count * 6 + 1)
    } finally {
      globalThis.encodeURIComponent = originalEncode
    }
  })
})
