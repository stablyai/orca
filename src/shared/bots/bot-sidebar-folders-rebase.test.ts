import { expect, it } from 'vitest'
import { rebaseBotSidebarFolders } from './bot-sidebar-folders-rebase'
import type { BotSidebarFolders } from './bot-sidebar-folders'

const open: BotSidebarFolders = {
  folders: [{ id: 'work', name: 'Work', collapsed: false }],
  membership: {}
}
const moved: BotSidebarFolders = {
  folders: [{ id: 'work', name: 'Work', collapsed: false }],
  membership: { 'local/review': 'work' }
}
const collapsed: BotSidebarFolders = {
  folders: [{ id: 'work', name: 'Work', collapsed: true }],
  membership: {}
}

it('keeps a move when a later edit only collapses the folder it started from', () => {
  expect(rebaseBotSidebarFolders(moved, open, collapsed)).toEqual({
    folders: [{ id: 'work', name: 'Work', collapsed: true }],
    membership: { 'local/review': 'work' }
  })
})

it('lets the later move of the same bot win', () => {
  const home: BotSidebarFolders = {
    folders: [
      { id: 'home', name: 'Home', collapsed: false },
      { id: 'work', name: 'Work', collapsed: false }
    ],
    membership: { 'local/review': 'work' }
  }
  const base: BotSidebarFolders = {
    folders: home.folders,
    membership: {}
  }
  const toHome: BotSidebarFolders = {
    folders: home.folders,
    membership: { 'local/review': 'home' }
  }
  expect(rebaseBotSidebarFolders(home, base, toHome).membership).toEqual({
    'local/review': 'home'
  })
})

it('keeps a newer move when an older snapshot deletes the folder the bot used to be in', () => {
  const current: BotSidebarFolders = {
    folders: [
      { id: 'home', name: 'Home', collapsed: false },
      { id: 'work', name: 'Work', collapsed: false }
    ],
    membership: { 'local/review': 'home' }
  }
  const base: BotSidebarFolders = {
    folders: current.folders,
    membership: { 'local/review': 'work' }
  }
  const deleted: BotSidebarFolders = {
    folders: [{ id: 'home', name: 'Home', collapsed: false }],
    membership: {}
  }
  expect(rebaseBotSidebarFolders(current, base, deleted)).toEqual({
    folders: [{ id: 'home', name: 'Home', collapsed: false }],
    membership: { 'local/review': 'home' }
  })
})

it('keeps a folder created in the current layout when the other edit only renames a different folder', () => {
  const created: BotSidebarFolders = {
    folders: [
      { id: 'home', name: 'Home', collapsed: false },
      { id: 'work', name: 'Work', collapsed: false }
    ],
    membership: {}
  }
  const renamed: BotSidebarFolders = {
    folders: [{ id: 'work', name: 'Client', collapsed: false }],
    membership: {}
  }
  expect(rebaseBotSidebarFolders(created, open, renamed).folders).toEqual([
    { id: 'home', name: 'Home', collapsed: false },
    { id: 'work', name: 'Client', collapsed: false }
  ])
})
