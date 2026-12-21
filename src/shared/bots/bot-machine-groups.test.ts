import { describe, expect, it } from 'vitest'
import {
  EMPTY_BOT_MACHINE_GROUPS,
  OTHER_MACHINE_ID,
  arrangeBotsByMachine,
  botMachineMemberKey,
  foldBotMachine,
  moveBotsToMachine,
  newestBotMachineGroups,
  normalizeBotMachineGroups,
  renameBotMachine,
  resetBotMachinePlacement,
  type BotMachineGroups
} from './bot-machine-groups'

const RS = 'aaaaaaaa-0000-4000-8000-000000000001'
const MAC = 'bbbbbbbb-0000-4000-8000-000000000002'

type Row = { id: string; machine: string | null; busy?: boolean }
const names = new Map([
  [RS, 'build-server-4000'],
  [MAC, 'macbook']
])
const arrange = (rows: Row[], groups: BotMachineGroups = EMPTY_BOT_MACHINE_GROUPS) =>
  arrangeBotsByMachine(rows, groups, {
    idOf: (row) => row.id,
    machineOf: (row) => row.machine,
    counts: (row) => ({ running: Number(row.busy === true), idle: Number(row.busy !== true) }),
    nameOf: (id) => names.get(id),
    otherTitle: 'Other'
  })
const shape = (sections: ReturnType<typeof arrange>) =>
  sections.map((s) => [s.title, s.rows.map((row) => row.id), s.running, s.idle])

const rows: Row[] = [
  { id: 'foreman', machine: RS, busy: true },
  { id: 'assistant', machine: MAC },
  { id: 'vanpelt-builder', machine: RS },
  { id: 'stray', machine: null },
  { id: 'keyescrow-builder', machine: RS, busy: true }
]

describe('arrangeBotsByMachine', () => {
  it('gives one known machine, and bots with no known machine, a section of their own', () => {
    expect(shape(arrange([{ id: 'a', machine: RS }]))).toEqual([['build-server-4000', ['a'], 0, 1]])
    expect(shape(arrange([{ id: 'a', machine: null, busy: true }]))).toEqual([
      ['Other', ['a'], 1, 0]
    ])
  })

  it('lists each bot under the machine it runs on, with unknown hosts under Other last', () => {
    expect(shape(arrange(rows))).toEqual([
      ['build-server-4000', ['foreman', 'vanpelt-builder', 'keyescrow-builder'], 2, 1],
      ['macbook', ['assistant'], 0, 1],
      ['Other', ['stray'], 0, 1]
    ])
  })

  it('places a bot that appears later under its machine without any saved state', () => {
    const later = [...rows, { id: 'new-bot', machine: MAC, busy: true }]
    expect(shape(arrange(later))[1]).toEqual(['macbook', ['assistant', 'new-bot'], 1, 1])
  })

  it('shows the saved title and fold, and the machine name again once the title is cleared', () => {
    let groups = renameBotMachine(EMPTY_BOT_MACHINE_GROUPS, RS, '  RS4000  ', 10)
    groups = foldBotMachine(groups, RS, true, 11)
    const [section] = arrange(rows, groups)
    expect(section).toMatchObject({ title: 'RS4000', titled: true, folded: true })
    const [cleared] = arrange(rows, renameBotMachine(groups, RS, '', 12))
    expect(cleared).toMatchObject({ title: 'build-server-4000', titled: false, folded: true })
  })

  it('lists a moved bot under the chosen machine and counts it there', () => {
    const key = botMachineMemberKey(RS, 'keyescrow-builder')
    const groups = moveBotsToMachine(
      EMPTY_BOT_MACHINE_GROUPS,
      [{ key, homeMachineId: RS }],
      MAC,
      10
    )
    expect(shape(arrange(rows, groups)).slice(0, 2)).toEqual([
      ['build-server-4000', ['foreman', 'vanpelt-builder'], 1, 1],
      ['macbook', ['assistant', 'keyescrow-builder'], 1, 1]
    ])
    expect(shape(arrange(rows, resetBotMachinePlacement(groups, [key], 11)))).toEqual(
      shape(arrange(rows))
    )
  })

  it('keeps the same id on two machines apart', () => {
    const twins: Row[] = [
      { id: 'bot', machine: RS },
      { id: 'bot', machine: MAC }
    ]
    const groups = moveBotsToMachine(
      EMPTY_BOT_MACHINE_GROUPS,
      [{ key: botMachineMemberKey(MAC, 'bot'), homeMachineId: MAC }],
      OTHER_MACHINE_ID,
      10
    )
    expect(shape(arrange(twins, groups))).toEqual([
      ['build-server-4000', ['bot'], 0, 1],
      ['Other', ['bot'], 0, 1]
    ])
  })

  it('counts every bot a row stands for', () => {
    const [section] = arrangeBotsByMachine(
      [{ id: 'folder', machine: RS }],
      EMPTY_BOT_MACHINE_GROUPS,
      {
        idOf: (row) => row.id,
        machineOf: (row) => row.machine,
        counts: () => ({ running: 2, idle: 3 }),
        nameOf: () => null,
        otherTitle: 'Other'
      }
    )
    expect(section).toMatchObject({ title: RS.slice(0, 8), running: 2, idle: 3 })
  })

  it('follows the saved machine order', () => {
    const groups = { ...EMPTY_BOT_MACHINE_GROUPS, order: [OTHER_MACHINE_ID, MAC] }
    expect(arrange(rows, groups).map((s) => s.title)).toEqual([
      'Other',
      'macbook',
      'build-server-4000'
    ])
  })
})

describe('machine group edits', () => {
  it('drops the override when a bot is moved back under its own machine', () => {
    const member = { key: botMachineMemberKey(RS, 'foreman'), homeMachineId: RS }
    const moved = moveBotsToMachine(EMPTY_BOT_MACHINE_GROUPS, [member], MAC, 10)
    expect(moved.overrides).toEqual({ [member.key]: MAC })
    expect(moveBotsToMachine(moved, [member], RS, 11).overrides).toEqual({})
  })

  it('returns the same object for an edit that changes nothing', () => {
    const groups = renameBotMachine(EMPTY_BOT_MACHINE_GROUPS, RS, 'RS4000', 10)
    expect(renameBotMachine(groups, RS, 'RS4000', 20)).toBe(groups)
    expect(foldBotMachine(groups, RS, false, 20)).toBe(groups)
    expect(resetBotMachinePlacement(groups, ['x/y'], 20)).toBe(groups)
  })

  it('stamps a later time than the copy it edits even when the clock is behind', () => {
    const groups = renameBotMachine(EMPTY_BOT_MACHINE_GROUPS, RS, 'RS4000', 500)
    expect(foldBotMachine(groups, RS, true, 100).updatedAt).toBe(501)
  })
})

describe('stored machine groups', () => {
  it('survives a round trip through JSON', () => {
    let groups = renameBotMachine(EMPTY_BOT_MACHINE_GROUPS, RS, 'RS4000', 10)
    groups = foldBotMachine(groups, MAC, true, 11)
    groups = moveBotsToMachine(groups, [{ key: `${RS}/a`, homeMachineId: RS }], MAC, 12)
    expect(normalizeBotMachineGroups(JSON.parse(JSON.stringify(groups)))).toEqual(groups)
  })

  it('drops malformed parts and keeps the rest', () => {
    expect(
      normalizeBotMachineGroups({
        updatedAt: 'soon',
        machines: { [RS]: { title: 'x'.repeat(200), folded: 'yes' }, [MAC]: 7, '': { title: 'a' } },
        overrides: { [`${RS}/a`]: MAC, [`${RS}/b`]: 3 },
        order: [RS, RS, 4]
      })
    ).toEqual({
      updatedAt: 0,
      machines: { [RS]: { title: 'x'.repeat(60) } },
      overrides: { [`${RS}/a`]: MAC },
      order: [RS]
    })
    expect(normalizeBotMachineGroups(null)).toEqual(EMPTY_BOT_MACHINE_GROUPS)
  })

  it('takes the newest copy among hosts', () => {
    const older = renameBotMachine(EMPTY_BOT_MACHINE_GROUPS, RS, 'Old', 10)
    const newer = renameBotMachine(EMPTY_BOT_MACHINE_GROUPS, RS, 'RS4000', 20)
    expect(newestBotMachineGroups([older, undefined, newer, { machines: 3 }])).toEqual(newer)
  })
})
