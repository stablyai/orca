import { describe, expect, it } from 'vitest'
import { botGroupDropAt, type BotGroupDropRow } from './bot-group-drop'

// Two group rows, 240px wide and 48px tall: one on this computer, one on a paired computer.
const RESEARCH: BotGroupDropRow = {
  groupId: 'local/research',
  hostId: 'local',
  memberIds: ['local/scout'],
  left: 0,
  right: 240,
  top: 0,
  bottom: 48
}
const BUILD: BotGroupDropRow = {
  groupId: 'runtime:side-pc/build',
  hostId: 'runtime:side-pc',
  memberIds: [],
  left: 0,
  right: 240,
  top: 48,
  bottom: 96
}
const ROWS = [RESEARCH, BUILD]
const TRIAGE = { id: 'local/triage', hostId: 'local' }
const at = (x: number, y: number) => ({ x, y })

describe('botGroupDropAt', () => {
  it("joins only inside the middle half of a group's row, so a reorder drop never joins", () => {
    expect(botGroupDropAt(at(120, 12), ROWS, TRIAGE)).toEqual({
      kind: 'join',
      groupId: 'local/research'
    })
    expect(botGroupDropAt(at(120, 35), ROWS, TRIAGE)).toEqual({
      kind: 'join',
      groupId: 'local/research'
    })
    expect(botGroupDropAt(at(120, 11), ROWS, TRIAGE)).toEqual({ kind: 'between' })
    expect(botGroupDropAt(at(120, 36), ROWS, TRIAGE)).toEqual({ kind: 'between' })
    expect(botGroupDropAt(at(120, 200), ROWS, TRIAGE)).toEqual({ kind: 'between' })
    // Level with the row's middle, but off the sidebar.
    expect(botGroupDropAt(at(240, 24), ROWS, TRIAGE)).toEqual({ kind: 'between' })
    expect(botGroupDropAt(at(-1, 24), ROWS, TRIAGE)).toEqual({ kind: 'between' })
  })

  it('never joins a group the bot is already in, or a group on another computer', () => {
    expect(botGroupDropAt(at(120, 24), ROWS, { id: 'local/scout', hostId: 'local' })).toEqual({
      kind: 'blocked',
      groupId: 'local/research',
      reason: 'member'
    })
    expect(botGroupDropAt(at(120, 72), ROWS, TRIAGE)).toEqual({
      kind: 'blocked',
      groupId: 'runtime:side-pc/build',
      reason: 'other-computer'
    })
  })
})
