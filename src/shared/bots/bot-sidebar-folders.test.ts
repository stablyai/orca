import { expect, it } from 'vitest'
import {
  collapsedBotSidebarFolderToExpand,
  EMPTY_BOT_SIDEBAR_FOLDERS,
  layoutBotSidebarRows,
  normalizeBotSidebarFolders,
  withBotSidebarEntryFolder,
  withBotSidebarFolderCollapsed,
  withNewBotSidebarFolder,
  withRenamedBotSidebarFolder,
  withoutBotSidebarFolder
} from './bot-sidebar-folders'

const entries = [{ id: 'local/a' }, { id: 'local/b' }, { id: 'local/c' }]

function ids(rows: ReturnType<typeof layoutBotSidebarRows<{ id: string }>>): string[] {
  return rows.map((row) => (row.kind === 'folder' ? `folder:${row.folder.name}` : row.id))
}

it('drops a missing or broken folder layout back to no folders', () => {
  expect(normalizeBotSidebarFolders(undefined)).toBe(EMPTY_BOT_SIDEBAR_FOLDERS)
  expect(normalizeBotSidebarFolders({ folders: 'nope', membership: [] })).toBe(
    EMPTY_BOT_SIDEBAR_FOLDERS
  )
  expect(
    normalizeBotSidebarFolders({
      folders: [
        { id: 'work', name: '  Work  ', collapsed: true },
        { id: 'work', name: 'Duplicate', collapsed: false },
        { id: 'bad id', name: 'Skipped', collapsed: false },
        { id: 'empty', name: '   ', collapsed: false }
      ],
      membership: {
        'local/a': 'work',
        'local/b': 'missing',
        'local/c': 'bad id',
        __proto__: 'work'
      }
    })
  ).toEqual({
    folders: [{ id: 'work', name: 'Work', collapsed: true }],
    membership: { 'local/a': 'work' }
  })
})

it('lists bots in their current order when nobody has made a folder', () => {
  const state = normalizeBotSidebarFolders({
    folders: [],
    membership: { 'local/a': 'gone' }
  })
  expect(ids(layoutBotSidebarRows(entries, state))).toEqual(['local/a', 'local/b', 'local/c'])
})

it('moves a bot into a folder and keeps the others at the top level', () => {
  let state = withNewBotSidebarFolder(EMPTY_BOT_SIDEBAR_FOLDERS, {
    id: 'work',
    name: 'Work',
    collapsed: false
  })
  state = withNewBotSidebarFolder(state, { id: 'home', name: 'Home', collapsed: false })
  state = withBotSidebarEntryFolder(state, 'local/b', 'work')
  state = withBotSidebarEntryFolder(state, 'local/a', 'work')
  expect(withBotSidebarEntryFolder(state, 'local/b', 'missing')).toBe(state)
  expect(ids(layoutBotSidebarRows(entries, state))).toEqual([
    'folder:Home',
    'folder:Work',
    'local/a',
    'local/b',
    'local/c'
  ])
})

it('hides a collapsed folder’s bots and still counts them', () => {
  let state = withNewBotSidebarFolder(EMPTY_BOT_SIDEBAR_FOLDERS, {
    id: 'work',
    name: 'Work',
    collapsed: false
  })
  state = withBotSidebarEntryFolder(state, 'local/a', 'work')
  state = withBotSidebarEntryFolder(state, 'local/c', 'work')
  state = withBotSidebarFolderCollapsed(state, 'work', true)
  const rows = layoutBotSidebarRows(entries, state)
  expect(ids(rows)).toEqual(['folder:Work', 'local/b'])
  expect(rows[0]).toMatchObject({ kind: 'folder', memberCount: 2, folder: { collapsed: true } })
})

it('renames a folder and ignores a blank name', () => {
  const state = withNewBotSidebarFolder(EMPTY_BOT_SIDEBAR_FOLDERS, {
    id: 'work',
    name: 'Work',
    collapsed: false
  })
  expect(withRenamedBotSidebarFolder(state, 'work', '   ').folders[0]?.name).toBe('Work')
  expect(withRenamedBotSidebarFolder(state, 'work', 'Client').folders[0]?.name).toBe('Client')
})

it('opens a collapsed folder only for a sidebar that renders folders', () => {
  const state = {
    folders: [{ id: 'work', name: 'Work', collapsed: true }],
    membership: { 'local/a': 'work' }
  }
  expect(collapsedBotSidebarFolderToExpand(state, 'local/a', true)).toBe('work')
  expect(collapsedBotSidebarFolderToExpand(state, 'local/a', false)).toBeNull()
  expect(collapsedBotSidebarFolderToExpand(state, 'local/b', true)).toBeNull()
})

it('deletes a folder by returning its bots to the top level', () => {
  let state = withNewBotSidebarFolder(EMPTY_BOT_SIDEBAR_FOLDERS, {
    id: 'work',
    name: 'Work',
    collapsed: true
  })
  state = withNewBotSidebarFolder(state, { id: 'home', name: 'Home', collapsed: false })
  state = withBotSidebarEntryFolder(state, 'local/a', 'work')
  state = withBotSidebarEntryFolder(state, 'local/b', 'home')
  const deleted = withoutBotSidebarFolder(state, 'work')
  expect(deleted.folders.map((folder) => folder.id)).toEqual(['home'])
  expect(deleted.membership).toEqual({ 'local/b': 'home' })
  expect(ids(layoutBotSidebarRows(entries, deleted))).toEqual([
    'folder:Home',
    'local/b',
    'local/a',
    'local/c'
  ])
})
