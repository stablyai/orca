import { describe, expect, it } from 'vitest'
import {
  diffEditorFileId,
  parseDiffEditorFileId,
  reownedDiffEditorFileId
} from './workspace-session-pane-ownership'

const WT = 'repo-1::/Users/me/src/my repo'

describe('diff editor file ids', () => {
  it('round-trip between a server (no owner) and a paired desktop (its environment)', () => {
    for (const relativePath of ['README.md', 'src/a b/c:d.ts', 'docs/x::y.md']) {
      const server = diffEditorFileId(WT, 'staged', relativePath, undefined)
      const desktop = reownedDiffEditorFileId(server, WT, 'env-7')
      expect(desktop).toBe(diffEditorFileId(WT, 'staged', relativePath, 'env-7'))
      expect(reownedDiffEditorFileId(desktop, WT, undefined)).toBe(server)
      expect(parseDiffEditorFileId(desktop, WT)).toEqual({ diffSource: 'staged', relativePath })
    }
  })

  it('leaves ids of other worktrees and non-diff ids unchanged', () => {
    const other = diffEditorFileId('repo-2::/x', 'unstaged', 'a.ts', 'env-7')
    expect(reownedDiffEditorFileId(other, WT, undefined)).toBe(other)
    expect(reownedDiffEditorFileId(`editor:${encodeURIComponent(WT)}:local:a.ts`, WT, 'e')).toBe(
      `editor:${encodeURIComponent(WT)}:local:a.ts`
    )
  })
})
