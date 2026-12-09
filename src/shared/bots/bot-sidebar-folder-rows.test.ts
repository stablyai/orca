import { expect, it } from 'vitest'
import {
  listBotSidebarFolders,
  normalizeBotSidebarFolderState,
  moveBotSidebarFolder,
  reorderBotSidebarFolders,
  removeBotSidebarFolder,
  withBotSidebarFolderPlacement,
  type BotSidebarFolder
} from './bot-sidebar-folders'
import {
  getBotSidebarGroupPath,
  moveBotSidebarGroup,
  removeBotSidebarGroup,
  type BotSidebarGroupParents
} from './bot-sidebar-group-parents'
import { buildBotSidebarFolderRows, getBotSidebarMemberships } from './bot-sidebar-folder-rows'

it('places groups and standalone bots together while folder placement overrides group nesting', () => {
  const folder = { id: 'personal', name: 'Personal', parentId: null }
  const board = 'local/board'
  const room = 'local/room'
  const bot = 'local/qa'
  const rows = buildBotSidebarFolderRows({
    entries: [
      { id: board, kind: 'group' },
      { id: room, kind: 'group' },
      { id: bot, kind: 'bot' }
    ] as const,
    folders: [folder],
    folderPlacements: { [room]: folder.id, [bot]: folder.id },
    groupParents: { [room]: board },
    isExpanded: () => true
  })

  expect(rows.map(({ kind, id, depth }) => [kind, id, depth])).toEqual([
    ['folder', 'bot-folder-row:personal', 0],
    ['entry', room, 1],
    ['entry', bot, 1],
    ['entry', board, 0]
  ])
})

it("reorders only one parent's folders without moving their flat storage slots", () => {
  const first = { id: 'first', name: 'First', parentId: null }
  const second = { id: 'second', name: 'Second', parentId: null }
  const third = { id: 'third', name: 'Third', parentId: null }
  const firstChild = { id: 'first-child', name: 'First child', parentId: first.id }
  const thirdChild = { id: 'third-child', name: 'Third child', parentId: first.id }
  const folders = [first, firstChild, second, thirdChild, third]

  expect(reorderBotSidebarFolders(folders, null, ['third', 'first', 'second'])).toEqual([
    third,
    firstChild,
    first,
    thirdChild,
    second
  ])
  expect(reorderBotSidebarFolders(folders, first.id, ['third-child', 'first-child'])).toEqual([
    first,
    thirdChild,
    second,
    firstChild,
    third
  ])
  expect(reorderBotSidebarFolders(folders, null, ['first', 'missing', 'second'])).toEqual(folders)
})

it('preserves folders and bot placements when reading, collapsing and editing a deep saved tree', () => {
  const folders = Array.from({ length: 12_000 }, (_, i): BotSidebarFolder => ({
    id: String(i),
    name: `Folder ${i}`,
    parentId: i === 0 ? null : String(i - 1)
  }))
  const folderPlacements = { 'local/qa': '11999', 'paired/qa': '11998' }
  const saved = normalizeBotSidebarFolderState(
    JSON.parse(JSON.stringify({ folders: folders.toReversed(), placements: folderPlacements }))
  )
  expect(listBotSidebarFolders(saved.folders).at(-1)).toEqual({
    folder: { id: '11999', name: 'Folder 11999', parentId: '11998' },
    depth: 11_999
  })
  expect(listBotSidebarFolders(saved.folders, '11998')).toHaveLength(11_998)
  expect(moveBotSidebarFolder(saved.folders, '0', '11999')).toEqual(saved.folders)

  const repaired = removeBotSidebarFolder(saved.folders, saved.placements, '11998')
  expect(repaired.placements).toEqual({ 'local/qa': '11999', 'paired/qa': '11997' })
  expect(repaired.folders.find((folder) => folder.id === '11999')?.parentId).toBe('11997')
  const entries = [
    { id: 'local/qa', kind: 'bot' },
    { id: 'paired/qa', kind: 'bot' },
    { id: 'local/room', kind: 'group' }
  ] as const
  const tree = { entries, folders: repaired.folders, folderPlacements: repaired.placements }
  const allRows = buildBotSidebarFolderRows({ ...tree, isExpanded: () => true })
  expect(allRows.filter((row) => row.kind === 'entry').map((row) => [row.id, row.depth])).toEqual([
    ['local/qa', 11_999],
    ['paired/qa', 11_998],
    ['local/room', 0]
  ])
  expect(
    buildBotSidebarFolderRows({ ...tree, isExpanded: (id) => id !== '0' }).map((row) => row.id)
  ).toEqual(['bot-folder-row:0', 'local/room'])
})

it("persists an explicit root separately from a grouped bot's default placement", () => {
  const bot = 'local/qa'
  const group = 'local/android'
  const folder = { id: 'personal', name: 'Personal', parentId: null }
  const saved = normalizeBotSidebarFolderState(
    JSON.parse(
      JSON.stringify({
        folders: [folder],
        placements: withBotSidebarFolderPlacement({ [bot]: folder.id }, bot, null)
      })
    )
  )
  const tree = {
    entries: [
      { id: group, kind: 'group' },
      { id: bot, kind: 'bot' }
    ] as const,
    folders: saved.folders,
    groupsByMember: new Map([[bot, [group]]]),
    isExpanded: () => true
  }
  expect(saved.placements).toEqual({ [bot]: null })
  const atRoot = buildBotSidebarFolderRows({ ...tree, folderPlacements: saved.placements })
  expect(atRoot.find((row) => row.id === bot)).toMatchObject({ kind: 'entry', parentId: null })
  expect(atRoot).toContainEqual(expect.objectContaining({ kind: 'member', entry: tree.entries[1] }))
  const automatic = withBotSidebarFolderPlacement(saved.placements, bot, undefined)
  const inGroup = buildBotSidebarFolderRows({ ...tree, folderPlacements: automatic })
  expect(automatic).toEqual({})
  expect(inGroup.find((row) => row.id === bot)).toMatchObject({ kind: 'entry', parentId: group })
  expect(removeBotSidebarFolder([folder], { [bot]: folder.id }, folder.id).placements).toEqual({
    [bot]: null
  })
})

it('keeps nested rooms and direct memberships distinct through save, fold and promotion', () => {
  const parent = 'local/product'
  const middle = 'local/mobile'
  const child = 'local/android'
  const coordinator = 'local/lead'
  const builder = 'local/build'
  const shared = 'runtime:office/qa'
  const entries = [
    { id: parent, kind: 'group' },
    { id: middle, kind: 'group' },
    { id: child, kind: 'group' },
    { id: coordinator, kind: 'bot' },
    { id: builder, kind: 'bot' },
    { id: shared, kind: 'bot' }
  ] as const
  const saved = normalizeBotSidebarFolderState(
    JSON.parse(
      JSON.stringify({
        groupParents: { [child]: middle, [middle]: parent }
      })
    )
  )
  expect(getBotSidebarGroupPath(saved.groupParents, child)).toEqual([child, middle, parent])
  expect(moveBotSidebarGroup(saved.groupParents, parent, child)).toBe(saved.groupParents)
  const groupsByMember = getBotSidebarMemberships(
    new Map([
      [parent, [coordinator, shared]],
      [child, [builder, shared]]
    ])
  )
  const tree = {
    entries,
    folders: [],
    folderPlacements: {},
    groupsByMember,
    isExpanded: () => true
  }
  const take = (parents: BotSidebarGroupParents, folded?: string) => {
    return buildBotSidebarFolderRows({
      ...tree,
      groupParents: parents,
      isGroupExpanded: (id) => id !== folded
    }).flatMap((row) => (row.kind === 'folder' ? [] : [[row.kind, row.entry.id, row.depth]]))
  }
  expect(take(saved.groupParents)).toEqual([
    ['entry', parent, 0],
    ['entry', middle, 1],
    ['entry', child, 2],
    ['entry', builder, 3],
    ['entry', shared, 3],
    ['entry', coordinator, 1],
    ['member', shared, 1]
  ])
  expect(take(saved.groupParents, middle)).toEqual([
    ['entry', parent, 0],
    ['entry', middle, 1],
    ['entry', coordinator, 1],
    ['member', shared, 1]
  ])
  const promoted = removeBotSidebarGroup(saved.groupParents, middle)
  expect(getBotSidebarGroupPath(promoted, child)).toEqual([child, parent])
})

it('normalizes malformed folder state without losing the reachable tree or explicit roots', () => {
  const saved = normalizeBotSidebarFolderState(
    JSON.parse(
      JSON.stringify({
        folders: [
          { id: 'a', name: ' A ', parentId: 'missing' },
          { id: 'a', name: 'duplicate', parentId: null },
          { id: 'b', name: 'B', parentId: 'c' },
          { id: 'c', name: 'C', parentId: 'b' },
          { id: '', name: 'empty id', parentId: null },
          { id: 'blank', name: '   ', parentId: null }
        ],
        placements: {
          'local/ok': 'a',
          'local/root': null,
          'local/bad-number': 4,
          __proto__: 'a'
        },
        groupParents: {
          'local/g1': 'local/g2',
          'local/g2': 'local/g1',
          bad: 'local/g1',
          'local/g3': 5
        }
      })
    )
  )
  expect(saved.folders).toEqual([
    { id: 'a', name: 'A', parentId: null },
    { id: 'b', name: 'B', parentId: 'c' },
    { id: 'c', name: 'C', parentId: null }
  ])
  expect(saved.placements).toEqual({ 'local/ok': 'a', 'local/root': null })
  expect(saved.groupParents).toEqual({ 'local/g1': 'local/g2' })
  expect(
    listBotSidebarFolders(saved.folders).map(({ folder, depth }) => [folder.id, depth])
  ).toEqual([
    ['a', 0],
    ['c', 0],
    ['b', 1]
  ])
})
