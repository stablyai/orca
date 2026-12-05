import { expect, it } from 'vitest'
import { EVENT_ONLY_SCHEDULE } from '../automation-event-triggers'
import {
  botResultsToChoice,
  botResultsToOf,
  botSchedulePatch,
  isSameBotTarget,
  missingBotResultsPlace,
  withBotResultsPlace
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

it('edits a Discord results place as its own kind', () => {
  const saved = { discordChannel: '222', ref: 'discord:111:222', label: 'Team › #reports' }
  expect(botResultsToChoice(saved)).toBe('discord')
  expect(botResultsToOf('discord')).toEqual({ discordChannel: '' })
  expect(withBotResultsPlace(saved, 'Team › #reports')).toBe(saved)
  expect(withBotResultsPlace(saved, 'https://discord.com/channels/1/2')).toEqual({
    discordChannel: 'https://discord.com/channels/1/2'
  })
  expect(missingBotResultsPlace({ resultsTo: { discordChannel: ' ' } })).toBe('discord')
  expect(missingBotResultsPlace({ resultsTo: saved })).toBeNull()
  const target = { botId: 'b', runsIn: 'new' as const, resultsTo: saved }
  expect(isSameBotTarget(target, { ...target, resultsTo: { ...saved, label: 'renamed' } })).toBe(
    true
  )
  expect(
    isSameBotTarget(target, {
      ...target,
      resultsTo: { discordChannel: '333', ref: 'discord:111:333' }
    })
  ).toBe(false)
})
