import { expect, it } from 'vitest'
import { EVENT_ONLY_SCHEDULE } from '../automation-event-triggers'
import {
  botResultsOf,
  botResultsToChoice,
  botSchedulePatch,
  isSameBotTarget
} from './bot-automation-target-edit'

const schedule = { rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0', dtstart: 1000, timezone: 'Asia/Tokyo' }

it('keeps the saved zone when a schedule changes', () => {
  const current = { rrule: 'FREQ=DAILY;BYHOUR=10;BYMINUTE=0', dtstart: 0 }
  expect(botSchedulePatch(false, current, schedule)).toEqual({
    rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0',
    dtstart: 1000
  })
})

it('sends this computer zone with a first schedule', () => {
  expect(botSchedulePatch(false, EVENT_ONLY_SCHEDULE, schedule)).toEqual({
    rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0',
    dtstart: 1000,
    timezone: 'Asia/Tokyo'
  })
})

it('reads "a new chat" back, and any other choice clears it', () => {
  const nowhere = { botId: 'b-1', runsIn: 'new', resultsTo: 'none' } as const
  const newChat = { ...nowhere, ...botResultsOf('new-chat') }
  expect(botResultsToChoice(newChat)).toBe('new-chat')
  expect(isSameBotTarget(nowhere, newChat)).toBe(false)
  expect(botResultsToChoice({ ...newChat, runsIn: 'chat' })).toBe('none')
  expect(isSameBotTarget(nowhere, { ...newChat, ...botResultsOf('none') })).toBe(true)
})
