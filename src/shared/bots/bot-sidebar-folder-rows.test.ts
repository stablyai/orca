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
import { buildBotSidebarFolderRows, getBotSidebarMemberships } from './bot-sidebar-folder-rows'
import { getBotSidebarBodyLocation } from './bot-sidebar-body-location'

it('places groups and standalone bots together while folder placement wins', () => {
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

it('lists each bot under one group and links it from the others', () => {
  const parent = 'local/product'
  const child = 'local/android'
  const coordinator = 'local/lead'
  const builder = 'local/build'
  const shared = 'runtime:office/qa'
  const entries = [
    { id: parent, kind: 'group' },
    { id: child, kind: 'group' },
    { id: coordinator, kind: 'bot' },
    { id: builder, kind: 'bot' },
    { id: shared, kind: 'bot' }
  ] as const
  const groupsByMember = getBotSidebarMemberships(
    new Map([
      [parent, [coordinator, shared]],
      [child, [builder, shared]]
    ])
  )
  const rows = buildBotSidebarFolderRows({
    entries,
    folders: [],
    folderPlacements: {},
    groupsByMember,
    isExpanded: () => true
  })
  expect(
    rows.flatMap((row) => (row.kind === 'folder' ? [] : [[row.kind, row.entry.id, row.depth]]))
  ).toEqual([
    ['entry', parent, 0],
    ['entry', coordinator, 1],
    ['member', shared, 1],
    ['entry', child, 0],
    ['entry', builder, 1],
    ['entry', shared, 1]
  ])
})

it('normalizes malformed folder state and drops legacy room parents', () => {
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
  expect(saved).not.toHaveProperty('groupParents')
  expect(
    listBotSidebarFolders(saved.folders).map(({ folder, depth }) => [folder.id, depth])
  ).toEqual([
    ['a', 0],
    ['c', 0],
    ['b', 1]
  ])
})

it('keeps a bot body while its group memberships shrink', () => {
  const alpha = 'local/alpha'
  const beta = 'local/beta'
  const bot = 'local/worker'
  const entries = [
    { id: alpha, kind: 'group' },
    { id: beta, kind: 'group' },
    { id: bot, kind: 'bot' }
  ] as const
  const rowsFor = (memberKeysByGroup: Map<string, readonly string[]>) =>
    buildBotSidebarFolderRows({
      entries,
      folders: [],
      folderPlacements: {},
      groupsByMember: getBotSidebarMemberships(memberKeysByGroup),
      isExpanded: () => true
    })
  const bodyParent = (memberKeysByGroup: Map<string, readonly string[]>) => {
    const row = rowsFor(memberKeysByGroup).find(
      (candidate) => candidate.kind === 'entry' && candidate.entry.id === bot
    )
    return row?.kind === 'entry' ? row.parentId : undefined
  }

  expect(
    bodyParent(
      new Map([
        [alpha, [bot]],
        [beta, [bot]]
      ])
    )
  ).toBe(alpha)
  expect(
    bodyParent(
      new Map([
        [alpha, []],
        [beta, [bot]]
      ])
    )
  ).toBe(beta)
  expect(
    bodyParent(
      new Map([
        [alpha, []],
        [beta, []]
      ])
    )
  ).toBeNull()
})

it('keeps an explicit folder placement when group memberships change', () => {
  const group = 'local/alpha'
  const bot = 'local/worker'
  const folder = { id: 'work', name: 'Work', parentId: null }
  const rows = buildBotSidebarFolderRows({
    entries: [
      { id: group, kind: 'group' },
      { id: bot, kind: 'bot' }
    ],
    folders: [folder],
    folderPlacements: { [bot]: folder.id },
    groupsByMember: getBotSidebarMemberships(new Map([[group, [bot]]])),
    isExpanded: () => true
  })
  const body = rows.find((row) => row.kind === 'entry' && row.entry.id === bot)
  expect(body?.kind === 'entry' ? body.parentId : undefined).toBe('bot-folder-row:work')
})

it('names where a bot body sits for link labels', () => {
  const group = 'local/alpha'
  const bot = 'local/worker'
  const folder = { id: 'work', name: 'Work', parentId: null }
  const groupNames = new Map([[group, 'Alpha']])

  expect(
    getBotSidebarBodyLocation({
      botKey: bot,
      folders: [],
      placements: {},
      membershipGroupKeys: [group],
      groupNames
    })
  ).toEqual({ kind: 'group', name: 'Alpha' })
  expect(
    getBotSidebarBodyLocation({
      botKey: bot,
      folders: [folder],
      placements: { [bot]: folder.id },
      membershipGroupKeys: [group],
      groupNames
    })
  ).toEqual({ kind: 'folder', name: 'Work' })
  expect(
    getBotSidebarBodyLocation({
      botKey: bot,
      folders: [],
      placements: {},
      membershipGroupKeys: [],
      groupNames
    })
  ).toEqual({ kind: 'root' })
})
