import { expect, it } from 'vitest'
import { botItemPanel } from './bot-item-number-panel'

const pilot = { id: 'pilot' }
const scout = { id: 'scout' }
const room = { id: 'room' }

it("opens another agent's item on that agent's page, and a group's or its own in place", () => {
  expect(botItemPanel({ bot: pilot, group: false }, 'scout', [pilot, scout])).toEqual({
    panel: scout,
    opensFirst: scout
  })
  expect(botItemPanel({ bot: pilot, group: false }, 'pilot', [pilot, scout])).toEqual({
    panel: pilot,
    opensFirst: null
  })
  expect(botItemPanel({ bot: room, group: true }, 'scout', [pilot, scout])).toEqual({
    panel: room,
    opensFirst: null
  })
  expect(botItemPanel({ bot: pilot, group: false }, 'gone', [pilot])).toBeNull()
})
