import { expect, it } from 'vitest'
import { botItemPanel } from './bot-item-number-panel'

const pilot = { id: 'pilot' }
const scout = { id: 'scout' }
const room = { id: 'room' }

it("opens another agent's item on that agent's page, and its own or a group member's in place", () => {
  expect(botItemPanel({ bot: pilot, memberIds: null }, 'scout', [pilot, scout])).toEqual({
    panel: scout,
    opensFirst: scout
  })
  expect(botItemPanel({ bot: pilot, memberIds: null }, 'pilot', [pilot, scout])).toEqual({
    panel: pilot,
    opensFirst: null
  })
  expect(botItemPanel({ bot: room, memberIds: ['scout'] }, 'scout', [pilot, scout])).toEqual({
    panel: room,
    opensFirst: null
  })
  expect(botItemPanel({ bot: room, memberIds: ['scout'] }, 'pilot', [pilot, scout])).toEqual({
    panel: pilot,
    opensFirst: pilot
  })
  expect(botItemPanel({ bot: room, memberIds: ['gone'] }, 'gone', [pilot])).toBeNull()
  expect(botItemPanel({ bot: pilot, memberIds: null }, 'gone', [pilot])).toBeNull()
})
