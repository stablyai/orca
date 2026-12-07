import { expect, it } from 'vitest'
import {
  arrangeBotSidebarFolderRows,
  moveBotToSidebarFolder,
  normalizeBotSidebarFolders
} from './bot-sidebar-folders'

it('never loses or duplicates a bot across a saved file, a move and a folder delete', () => {
  const saved = normalizeBotSidebarFolders([
    { id: 'a', name: ' Gerais ', botKeys: ['local/tokyo', 'local/laila', 7] },
    { id: 'b', name: 'Pessoal', collapsed: true, botKeys: ['local/laila'] },
    { id: 'c', name: '  ' },
    null
  ])
  expect(saved).toEqual([
    { id: 'a', name: 'Gerais', collapsed: false, botKeys: ['local/tokyo', 'local/laila'] },
    { id: 'b', name: 'Pessoal', collapsed: true, botKeys: [] }
  ])
  const moved = moveBotToSidebarFolder(saved, 'local/tokyo', 'b')
  expect(moved.map((folder) => folder.botKeys)).toEqual([['local/laila'], ['local/tokyo']])

  const entries = [{ id: 'local/tokyo' }, { id: 'local/laila' }, { id: 'local/vagas' }]
  expect(arrangeBotSidebarFolderRows(entries, moved).map((row) => row.id)).toEqual([
    'local/vagas',
    'folder:a',
    'local/laila',
    'folder:b'
  ])
  // Deleting a folder returns its bots to the unfiled list.
  expect(arrangeBotSidebarFolderRows(entries, []).map((row) => row.id)).toEqual(
    entries.map((entry) => entry.id)
  )
})
