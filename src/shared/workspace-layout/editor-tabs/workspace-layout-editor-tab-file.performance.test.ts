// Perf contract (PR #67578, STA-27689): bare-path editor tab lookups and closes must not run
// ownedEditorFileId / encodeURIComponent across the full editor file list.

import { describe, expect, it } from 'vitest'
import { editorTabFile, keptAfterEditorClose } from './workspace-layout-editor-tab-file'

describe('workspace-layout-editor-tab-file scale contract (STA-27689)', () => {
  it('skips encodeURIComponent during bare-path tab lookups and closes at 100 files', () => {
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
