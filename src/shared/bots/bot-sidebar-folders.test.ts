import { describe, expect, it } from 'vitest'
import {
  BOT_SIDEBAR_UNGROUPED_FOLDER_ID as UNGROUPED,
  DEFAULT_BOT_SIDEBAR_FOLDERS,
  applyBotSidebarFolderDrop,
  botSidebarFolderIdOf,
  botSidebarFolderRowId as row,
  createBotSidebarFolder,
  deleteBotSidebarFolder,
  expandBotSidebarFolderOf,
  moveBotToSidebarFolder,
  normalizeBotSidebarFolders,
  renameBotSidebarFolder,
  rowIdsAfterReorder,
  sectionBotSidebarEntries,
  setBotSidebarFolderCollapsed,
  type BotSidebarFolders
} from './bot-sidebar-folders'

const entries = (...ids: string[]) => ids.map((id) => ({ id }))
const ids = (list: { id: string }[]) => list.map(({ id }) => id)

function twoFolders(): BotSidebarFolders {
  let state = createBotSidebarFolder(DEFAULT_BOT_SIDEBAR_FOLDERS, 'p1', 'Photo app')
  state = createBotSidebarFolder(state, 'p2', 'Other project')
  state = moveBotToSidebarFolder(state, 'local/dev', 'p1')
  state = moveBotToSidebarFolder(state, 'local/review', 'p1')
  return moveBotToSidebarFolder(state, 'local/x', 'p2')
}

describe('bot sidebar folders', () => {
  it('starts empty and adds Ungrouped with the first folder', () => {
    expect(normalizeBotSidebarFolders(undefined)).toEqual(DEFAULT_BOT_SIDEBAR_FOLDERS)
    const state = createBotSidebarFolder(DEFAULT_BOT_SIDEBAR_FOLDERS, 'p1', '  Project  ')
    expect(state.folders.map((f) => [f.id, f.name])).toEqual([
      [UNGROUPED, ''],
      ['p1', 'Project']
    ])
  })

  it('normalizes bad saved values and drops duplicate keys', () => {
    const state = normalizeBotSidebarFolders({
      folders: [
        { id: 'p1', name: 'A', keys: ['h/a', 'h/a', 3], collapsed: 'yes' },
        { id: 'p1', name: 'dup' },
        { id: 'a/b', name: 'slash' },
        { id: 'p2', name: 'B', keys: ['h/a', 'h/b'], collapsed: true },
        null
      ]
    })
    expect(state.folders).toEqual([
      { id: UNGROUPED, name: '', collapsed: false, keys: [] },
      { id: 'p1', name: 'A', collapsed: false, keys: ['h/a'] },
      { id: 'p2', name: 'B', collapsed: true, keys: ['h/b'] }
    ])
    // Only Ungrouped left means nothing is grouped.
    expect(normalizeBotSidebarFolders({ folders: [{ id: UNGROUPED, keys: ['h/a'] }] })).toEqual(
      DEFAULT_BOT_SIDEBAR_FOLDERS
    )
  })

  it('renames, but never Ungrouped and never to blank', () => {
    const state = twoFolders()
    expect(renameBotSidebarFolder(state, 'p1', 'New').folders[1]!.name).toBe('New')
    expect(renameBotSidebarFolder(state, 'p1', '   ')).toBe(state)
    expect(renameBotSidebarFolder(state, UNGROUPED, 'x')).toBe(state)
  })

  it('deleting a folder moves its bots to Ungrouped, and the last one restores the flat list', () => {
    let state = twoFolders()
    state = moveBotToSidebarFolder(state, 'local/u', UNGROUPED)
    state = deleteBotSidebarFolder(state, 'p1')
    expect(state.folders.map((f) => f.id)).toEqual([UNGROUPED, 'p2'])
    expect(state.folders[0]!.keys).toEqual(['local/u', 'local/dev', 'local/review'])
    expect(deleteBotSidebarFolder(state, UNGROUPED)).toBe(state)
    expect(deleteBotSidebarFolder(state, 'p2')).toEqual(DEFAULT_BOT_SIDEBAR_FOLDERS)
  })

  it('moves a bot between folders, keeping one folder per bot', () => {
    const state = moveBotToSidebarFolder(twoFolders(), 'local/dev', 'p2')
    expect(botSidebarFolderIdOf(state, 'local/dev')).toBe('p2')
    expect(state.folders.find((f) => f.id === 'p1')!.keys).toEqual(['local/review'])
    expect(botSidebarFolderIdOf(state, 'local/new')).toBe(UNGROUPED)
    expect(moveBotToSidebarFolder(state, 'local/dev', 'missing')).toBe(state)
  })

  it('expands the folder holding a key', () => {
    let state = setBotSidebarFolderCollapsed(twoFolders(), 'p1', true)
    expect(state.folders[1]!.collapsed).toBe(true)
    state = expandBotSidebarFolderOf(state, 'local/review')
    expect(state.folders[1]!.collapsed).toBe(false)
  })

  it('sections entries: manual uses saved order with unknown bots on top', () => {
    const state = twoFolders()
    const list = entries('local/new', 'local/review', 'local/x', 'local/dev')
    const manual = sectionBotSidebarEntries(state, list, true)
    expect(manual.map((s) => [s.folder.id, ids(s.entries)])).toEqual([
      [UNGROUPED, ['local/new']],
      ['p1', ['local/dev', 'local/review']],
      ['p2', ['local/x']]
    ])
    const ranked = sectionBotSidebarEntries(state, list, false)
    expect(ids(ranked[1]!.entries)).toEqual(['local/review', 'local/dev'])
  })

  it('a dragged bot joins the folder above it; hidden members stay', () => {
    let state = twoFolders()
    state = moveBotToSidebarFolder(state, 'local/hidden', 'p1')
    const before = [
      row(UNGROUPED),
      'local/u',
      row('p1'),
      'local/dev',
      'local/review',
      row('p2'),
      'local/x'
    ]
    const after = [
      row(UNGROUPED),
      'local/u',
      row('p1'),
      'local/review',
      row('p2'),
      'local/dev',
      'local/x'
    ]
    const next = applyBotSidebarFolderDrop(state, before, after)
    expect(next.folders.find((f) => f.id === 'p1')!.keys).toEqual(['local/review', 'local/hidden'])
    expect(next.folders.find((f) => f.id === 'p2')!.keys).toEqual(['local/dev', 'local/x'])
    expect(next.folders[0]!.keys).toEqual(['local/u'])
  })

  it('a dragged header moves its whole folder', () => {
    const state = twoFolders()
    const before = [row(UNGROUPED), row('p1'), 'local/dev', 'local/review', row('p2'), 'local/x']
    // p2's header dropped above p1's: only the folder order changes.
    const after = [row(UNGROUPED), row('p2'), row('p1'), 'local/dev', 'local/review', 'local/x']
    const next = applyBotSidebarFolderDrop(state, before, after)
    expect(next.folders.map((f) => f.id)).toEqual([UNGROUPED, 'p2', 'p1'])
    expect(next.folders.find((f) => f.id === 'p2')!.keys).toEqual(['local/x'])
  })

  it('rebuilds the dropped order from the drag updates', () => {
    expect(
      rowIdsAfterReorder(
        ['a', 'b', 'c', 'd'],
        new Map([
          ['d', 1],
          ['b', 2],
          ['c', 3]
        ])
      )
    ).toEqual(['a', 'd', 'b', 'c'])
    expect(
      rowIdsAfterReorder(
        ['a', 'b', 'c'],
        new Map([
          ['a', 2],
          ['b', 0],
          ['c', 1]
        ])
      )
    ).toEqual(['b', 'c', 'a'])
  })
})
