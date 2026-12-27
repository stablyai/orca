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

  it("re-owns a submodule's own staged diff without merging it into the parent's staged pointer", () => {
    const server = 'repo-1::/r::diff::staged-in-submodule::vendor/a.txt'
    const desktop = reownedDiffEditorFileId(server, 'repo-1::/r', 'env-7')
    expect(desktop).toBe('editor-diff:repo-1%3A%3A%2Fr:env-7:staged-in-submodule:vendor%2Fa.txt')
    expect(reownedDiffEditorFileId(desktop, 'repo-1::/r', undefined)).toBe(server)
  })
})
