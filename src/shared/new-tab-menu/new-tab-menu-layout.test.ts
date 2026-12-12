import { describe, expect, it } from 'vitest'
import {
  arrangeNewTabMenuItems,
  buildNewTabMenuLayout,
  withNewTabMenuItemHidden
} from './new-tab-menu-layout'

describe('new-tab-menu-layout malformed input handling', () => {
  const items = [{ id: 'a' }, { id: 'b' }, { id: 'c' }]

  it('normalizes malformed layouts instead of throwing', () => {
    const malformed = JSON.parse('{"order":"not-an-array","hidden":42}')
    expect(arrangeNewTabMenuItems(items, malformed)).toEqual({
      visible: items,
      hidden: []
    })
    expect(buildNewTabMenuLayout(['b', 'a'], ['c'], malformed)).toEqual({
      order: ['b', 'a', 'c'],
      hidden: ['c']
    })
    expect(withNewTabMenuItemHidden(malformed, 'b', true)).toEqual({
      order: [],
      hidden: ['b']
    })
  })
})

describe('new-tab-menu-layout backward compatibility with newly added items', () => {
  const gitWorkspaceItems = [
    { id: 'terminal', locked: true },
    { id: 'browser' },
    { id: 'markdown' },
    { id: 'git-graph' },
    { id: 'mobile-emulator' }
  ]

  it('inserts an unseen git-graph item after its default predecessor without disturbing saved order or hidden items', () => {
    const legacyLayout = {
      order: ['terminal', 'markdown', 'browser', 'mobile-emulator'],
      hidden: ['browser']
    }
    const arranged = arrangeNewTabMenuItems(gitWorkspaceItems, legacyLayout)
    expect(arranged.visible.map((item) => item.id)).toEqual([
      'terminal',
      'markdown',
      'git-graph',
      'mobile-emulator'
    ])
    expect(arranged.hidden.map((item) => item.id)).toEqual(['browser'])
  })

  it('preserves saved git-graph placement and hidden state when editing the layout in a folder workspace', () => {
    const savedInGitWorkspace = {
      order: ['terminal', 'git-graph', 'browser', 'markdown'],
      hidden: ['git-graph']
    }
    // Folder workspaces omit git-graph; reordering remaining items must keep git-graph's saved slot and visibility.
    const updatedInFolderWorkspace = buildNewTabMenuLayout(
      ['terminal', 'markdown', 'browser'],
      [],
      savedInGitWorkspace
    )
    expect(updatedInFolderWorkspace).toEqual({
      order: ['terminal', 'git-graph', 'markdown', 'browser'],
      hidden: ['git-graph']
    })

    const restoredInGitWorkspace = arrangeNewTabMenuItems(
      gitWorkspaceItems.slice(0, 4),
      updatedInFolderWorkspace
    )
    expect(restoredInGitWorkspace.visible.map((item) => item.id)).toEqual([
      'terminal',
      'markdown',
      'browser'
    ])
    expect(restoredInGitWorkspace.hidden.map((item) => item.id)).toEqual(['git-graph'])
  })
})
