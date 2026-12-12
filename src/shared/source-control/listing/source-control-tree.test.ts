import { describe, expect, it } from 'vitest'
import { buildSourceControlTree, collectSourceControlTreeFileEntries } from './source-control-tree'

describe('buildSourceControlTree', () => {
  it('treats a backslash in a git path as part of the file name', () => {
    const roots = buildSourceControlTree('untracked', [
      { path: 'docs/other.md' },
      { path: 'docs\\guide.md' }
    ])

    expect(roots.map((node) => `${node.type}:${node.path}`)).toEqual([
      'directory:docs',
      'file:docs\\guide.md'
    ])
    expect(collectSourceControlTreeFileEntries(roots[0]!).map((entry) => entry.path)).toEqual([
      'docs/other.md'
    ])
  })
})
