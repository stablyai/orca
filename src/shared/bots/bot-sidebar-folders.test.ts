import { describe, expect, it } from 'vitest'
import {
  arrangeBotSidebarTopLevel,
  buildBotSidebarFolderRows,
  createBotSidebarFolder,
  deleteBotSidebarFolder,
  mergeBotSidebarBucketOrder,
  moveBotToSidebarFolder,
  normalizeBotSidebarFolderState,
  EMPTY_BOT_SIDEBAR_FOLDER_STATE,
  type BotSidebarFolderState
} from './bot-sidebar-folders'

type Entry = { id: string; kind: 'bot' | 'group' }
const bot = (id: string): Entry => ({ id, kind: 'bot' })

function shape(rows: ReturnType<typeof buildBotSidebarFolderRows<Entry>>): string[] {
  return rows.map((row) =>
    row.kind === 'folder'
      ? `[${row.folder.name}${row.collapsed ? ' folded' : ''} ${row.members.length}]`
      : `${row.folderId ? '  ' : ''}${row.id}`
  )
}

function withFolders(...names: string[]): BotSidebarFolderState {
  return names.reduce(
    (state, name) => createBotSidebarFolder(state, { id: name.toLowerCase(), name }),
    EMPTY_BOT_SIDEBAR_FOLDER_STATE
  )
}

describe('bot sidebar folders', () => {
  it('lists folders in order with their bots in list order, then loose rows; groups stay loose', () => {
    let state = withFolders('Clients', 'Projects', 'Shared')
    state = moveBotToSidebarFolder(state, 'local/c2', 'clients')
    state = moveBotToSidebarFolder(state, 'local/c1', 'clients')
    state = moveBotToSidebarFolder(state, 'local/research', 'shared')
    // A group never goes in a folder, even with a placement.
    state = moveBotToSidebarFolder(state, 'local/room', 'shared')
    state = {
      ...state,
      topOrder: ['bot-folder:shared', 'bot-folder:clients', 'bot-folder:projects']
    }
    const entries = [
      bot('local/c1'),
      bot('local/loose'),
      bot('local/c2'),
      bot('local/research'),
      { id: 'local/room', kind: 'group' as const }
    ]
    expect(shape(buildBotSidebarFolderRows(entries, state, () => false))).toEqual([
      '[Shared 1]',
      '  local/research',
      '[Clients 2]',
      '  local/c1',
      '  local/c2',
      '[Projects 0]',
      'local/loose',
      'local/room'
    ])
  })

  it('ignores a stale placement for a bot that is gone, and drops placements to unknown folders', () => {
    const state = moveBotToSidebarFolder(withFolders('Clients'), 'local/deleted', 'clients')
    expect(shape(buildBotSidebarFolderRows([bot('local/a')], state, () => false))).toEqual([
      '[Clients 0]',
      'local/a'
    ])
    const stored = normalizeBotSidebarFolderState({
      folders: [{ id: 'x', name: ' X ' }, { id: 'x', name: 'dup' }, { name: 'no id' }],
      placements: { 'local/a': 'x', 'local/b': 'missing', 'local/c': 7 }
    })
    expect(stored).toEqual({
      folders: [{ id: 'x', name: 'X' }],
      placements: { 'local/a': 'x' },
      topOrder: []
    })
    expect(normalizeBotSidebarFolderState('garbage')).toEqual(EMPTY_BOT_SIDEBAR_FOLDER_STATE)
    // Moving out with null, or into a folder that doesn't exist, leaves the bot loose.
    expect(moveBotToSidebarFolder(state, 'local/deleted', null).placements).toEqual({})
    expect(moveBotToSidebarFolder(state, 'local/deleted', 'nope').placements).toEqual({})
  })

  it('deleting a folder returns its bots to loose and leaves other folders alone', () => {
    let state = withFolders('Clients', 'Shared')
    state = moveBotToSidebarFolder(state, 'local/a', 'clients')
    state = moveBotToSidebarFolder(state, 'local/b', 'shared')
    state = deleteBotSidebarFolder(state, 'clients')
    expect(state.placements).toEqual({ 'local/b': 'shared' })
    expect(
      shape(buildBotSidebarFolderRows([bot('local/a'), bot('local/b')], state, () => false))
    ).toEqual(['[Shared 1]', '  local/b', 'local/a'])
  })

  it('reorders one folder within the slots its bots already hold, keeping one host-wide order', () => {
    // Saved (global) order across loose rows, two folders and a hidden paused bot.
    const saved = ['loose1', 'acme', 'paused', 'globex', 'room', 'homelab', 'orca']
    // Dropping Globex above Acme in Clients: only those two trade places.
    expect(mergeBotSidebarBucketOrder(saved, ['globex', 'acme'])).toEqual([
      'loose1',
      'globex',
      'paused',
      'acme',
      'room',
      'homelab',
      'orca'
    ])
    // Every row gets a distinct index, never per-folder 0..n that collide with other folders.
    const merged = mergeBotSidebarBucketOrder(saved, ['orca', 'homelab'])
    expect(new Set(merged).size).toBe(saved.length)
    expect(merged.indexOf('orca')).toBe(5)
    expect(merged.indexOf('loose1')).toBe(0)
  })

  it('mixes folders and loose rows in one top level; old saves list folders first', () => {
    let state = moveBotToSidebarFolder(withFolders('Clients', 'Shared'), 'local/c1', 'clients')
    const entries = [bot('local/chief'), bot('local/c1'), bot('local/x'), bot('local/y')]
    // No saved top order (an older save): folders, then loose rows, as before.
    expect(shape(buildBotSidebarFolderRows(entries, state, () => true))).toEqual([
      '[Clients folded 1]',
      '[Shared folded 0]',
      'local/chief',
      'local/x',
      'local/y'
    ])
    // Chief on top, a bot between the folders.
    state = {
      ...state,
      topOrder: ['local/chief', 'bot-folder:clients', 'local/x', 'bot-folder:shared', 'local/y']
    }
    expect(shape(buildBotSidebarFolderRows(entries, state, () => false))).toEqual([
      'local/chief',
      '[Clients 1]',
      '  local/c1',
      'local/x',
      '[Shared 0]',
      'local/y'
    ])
    // A new bot follows; a bot moved into a folder leaves its slot; a new folder leads.
    state = moveBotToSidebarFolder(state, 'local/x', 'shared')
    state = createBotSidebarFolder(state, { id: 'new', name: 'New' })
    expect(
      shape(buildBotSidebarFolderRows([...entries, bot('local/z')], state, () => true))
    ).toEqual([
      '[New folded 0]',
      'local/chief',
      '[Clients folded 1]',
      '[Shared folded 1]',
      'local/y',
      'local/z'
    ])
    // Survives a restart.
    expect(normalizeBotSidebarFolderState(JSON.parse(JSON.stringify(state))).topOrder).toEqual(
      state.topOrder
    )
  })

  describe('in a sort other than Manual', () => {
    // Saved Manual order: Clients, x, Shared, y, and an empty folder.
    let state = withFolders('Clients', 'Shared', 'Empty')
    state = moveBotToSidebarFolder(state, 'local/c1', 'clients')
    state = moveBotToSidebarFolder(state, 'local/c2', 'clients')
    state = moveBotToSidebarFolder(state, 'local/s1', 'shared')
    state = {
      ...state,
      topOrder: [
        'bot-folder:clients',
        'local/x',
        'bot-folder:shared',
        'local/y',
        'bot-folder:empty'
      ]
    }
    const named = (id: string, name: string) => ({ ...bot(id), name })
    const nameOf = (entry: { name: string }): string => entry.name

    it('ranks a folder by its best member and sorts its bots the same way; empty folders last', () => {
      // Ranked (Agent activity or Recent): s1 most active, then y, c2, x, c1.
      const ranked = ['local/s1', 'local/y', 'local/c2', 'local/x', 'local/c1'].map(bot)
      expect(
        shape(buildBotSidebarFolderRows(ranked, state, () => false, { kind: 'list' }))
      ).toEqual([
        '[Shared 1]',
        '  local/s1',
        'local/y',
        '[Clients 2]',
        '  local/c2',
        '  local/c1',
        'local/x',
        '[Empty 0]'
      ])
    })

    it('by Name, folders sort by their own names among the bots', () => {
      const byName = [
        named('local/c1', 'Alpha'),
        named('local/x', 'Bravo'),
        named('local/s1', 'Delta'),
        named('local/c2', 'Echo'),
        named('local/y', 'Zulu')
      ]
      expect(
        shape(buildBotSidebarFolderRows(byName, state, () => false, { kind: 'name', nameOf }))
      ).toEqual([
        'local/x',
        '[Clients 2]',
        '  local/c1',
        '  local/c2',
        '[Shared 1]',
        '  local/s1',
        'local/y',
        '[Empty 0]'
      ])
    })
  })

  describe('with sticky folders', () => {
    let state = withFolders('Clients', 'Shared')
    state = moveBotToSidebarFolder(state, 'local/c1', 'clients')
    state = moveBotToSidebarFolder(state, 'local/c2', 'clients')
    state = moveBotToSidebarFolder(state, 'local/s1', 'shared')
    state = {
      ...state,
      sticky: true,
      topOrder: ['bot-folder:clients', 'local/x', 'bot-folder:shared', 'local/y']
    }
    // Saved (Manual) order, and one other sort's ranking of the same rows.
    const savedIds = ['local/c1', 'local/c2', 'local/x', 'local/s1', 'local/y', 'local/new']
    const ranked = ['local/new', 'local/y', 'local/s1', 'local/c2', 'local/x', 'local/c1'].map(bot)

    it('keeps the top level in Manual order and sorts only the bots inside folders', () => {
      expect(
        shape(buildBotSidebarFolderRows(ranked, state, () => false, { kind: 'list', savedIds }))
      ).toEqual([
        '[Clients 2]',
        '  local/c2',
        '  local/c1',
        'local/x',
        '[Shared 1]',
        '  local/s1',
        'local/y',
        'local/new'
      ])
      // Off, the top level sorts again; the flag survives a restart and a folder delete.
      const { sticky: _sticky, ...off } = state
      expect(
        shape(buildBotSidebarFolderRows(ranked, off, () => false, { kind: 'list', savedIds }))[0]
      ).toBe('local/new')
      const restored = normalizeBotSidebarFolderState(JSON.parse(JSON.stringify(state)))
      expect(deleteBotSidebarFolder(restored, 'shared').sticky).toBe(true)
    })
  })

  it('in Manual, saved rows keep their places and an unsaved row follows its list neighbour', () => {
    // c (new, or back out of a folder) sorts first: a must stay above F.
    expect(arrangeBotSidebarTopLevel(['c', 'a', 'b'], ['F'], ['a', 'F', 'b'])).toEqual([
      'c',
      'a',
      'F',
      'b'
    ])
    expect(arrangeBotSidebarTopLevel(['a', 'b', 'c'], ['F'], ['a', 'F', 'c'])).toEqual([
      'a',
      'b',
      'F',
      'c'
    ])
    // A drop is shown at once, before the hosts' new order arrives.
    expect(arrangeBotSidebarTopLevel(['a', 'b'], ['F'], ['b', 'a', 'F'])).toEqual(['b', 'a', 'F'])
    // An older save: folders first, then rows.
    expect(arrangeBotSidebarTopLevel(['a', 'b'], ['F', 'G'], [])).toEqual(['F', 'G', 'a', 'b'])
  })

  it('deleting a folder drops its saved place and sends its freed bots last, as a move out does', () => {
    let state = moveBotToSidebarFolder(withFolders('Clients'), 'local/b', 'clients')
    state = { ...state, topOrder: ['local/b', 'local/a', 'bot-folder:clients'] }
    expect(deleteBotSidebarFolder(state, 'clients').topOrder).toEqual(['local/a', 'local/b'])
  })
})
