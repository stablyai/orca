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

  it('leaves branch, commit and owner-qualified diffs unchanged', () => {
    for (const id of [
      `${WT}::diff::branch::origin/main::v3::src/a.ts`,
      `${WT}::diff::commit::abc123::src/a.ts`,
      `${WT}::diff::combined-all::all`,
      `${WT}::diff::staged::src/a.ts::owner::${encodeURIComponent('ssh:box')}`
    ]) {
      expect(reownedDiffEditorFileId(id, WT, 'env-7')).toBe(id)
      expect(reownedDiffEditorFileId(id, WT, undefined)).toBe(id)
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
