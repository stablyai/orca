import { describe, expect, it } from 'vitest'
import { botGroupDropAt, type BotGroupDropRow } from './bot-group-drop'

// Two group rows, 48px tall: one on this computer, one on a paired computer.
const RESEARCH: BotGroupDropRow = {
  groupId: 'local/research',
  hostId: 'local',
  memberIds: ['local/scout'],
  top: 0,
  bottom: 48
}
const BUILD: BotGroupDropRow = {
  groupId: 'runtime:side-pc/build',
  hostId: 'runtime:side-pc',
  memberIds: [],
  top: 48,
  bottom: 96
}
const ROWS = [RESEARCH, BUILD]
const TRIAGE = { id: 'local/triage', hostId: 'local' }

describe('botGroupDropAt', () => {
  it("joins only on the middle half of a group's row, so a reorder drop never joins", () => {
    expect(botGroupDropAt(12, ROWS, TRIAGE)).toEqual({ kind: 'join', groupId: 'local/research' })
    expect(botGroupDropAt(35, ROWS, TRIAGE)).toEqual({ kind: 'join', groupId: 'local/research' })
    expect(botGroupDropAt(11, ROWS, TRIAGE)).toEqual({ kind: 'between' })
    expect(botGroupDropAt(36, ROWS, TRIAGE)).toEqual({ kind: 'between' })
    expect(botGroupDropAt(200, ROWS, TRIAGE)).toEqual({ kind: 'between' })
  })

  it('never joins a group the bot is already in, or a group on another computer', () => {
    expect(botGroupDropAt(24, ROWS, { id: 'local/scout', hostId: 'local' })).toEqual({
      kind: 'blocked',
      groupId: 'local/research',
      reason: 'member'
    })
    expect(botGroupDropAt(72, ROWS, TRIAGE)).toEqual({
      kind: 'blocked',
      groupId: 'runtime:side-pc/build',
      reason: 'other-computer'
    })
  })
})
