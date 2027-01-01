import { expect, it } from 'vitest'
import { englishTranslate } from '../../i18n/english-translate'
import { makeTestBotItem } from './bot-item.test-fixture'
import {
  botItemWaitActiveWakeTexts,
  botItemWaitConsiderPlanned,
  botItemWaitStructuredLine,
  botItemWaitWakeLine
} from './bot-item-wait-wake'

it('lays out structured wait fields without implying Orca watches the named dependency', () => {
  const item = makeTestBotItem(1, {
    status: 'waiting',
    wait: {
      text: 'Release is unscheduled',
      at: 100,
      on: { type: 'external', ref: 'release' },
      role: 'architect'
    }
  })
  expect(botItemWaitStructuredLine(item.wait, englishTranslate)).toBe(
    'Doing: architect · Waiting on: external release · Needs you: no'
  )
  expect(botItemWaitWakeLine(item, englishTranslate)).toBeNull()
})

it('names the active PR watch that wakes the bot', () => {
  const item = makeTestBotItem(1, {
    status: 'waiting',
    wait: {
      text: 'CI on acme/app#123',
      at: 100,
      wake: { watches: ['acme/app#123'], automations: [] }
    }
  })
  expect(botItemWaitWakeLine(item, englishTranslate)).toBe('Watching PR #123')
  expect(botItemWaitConsiderPlanned(item, englishTranslate)).toBeNull()
})

it('says note only with one 3-day check-back, and suggests Planned for unscheduled work', () => {
  const item = makeTestBotItem(1, {
    status: 'waiting',
    wait: {
      text: 'Next release',
      at: 100,
      wake: { watches: [], automations: [], checkBack: { dueAt: 1000 }, considerPlanned: true }
    }
  })
  expect(botItemWaitWakeLine(item, englishTranslate)).toBe(
    'Note only · One check-back after 3 days'
  )
  expect(botItemWaitConsiderPlanned(item, englishTranslate)).toBe('Consider Planned')
})

it('says checked back once and no active watch after the check-back fired', () => {
  const item = makeTestBotItem(1, {
    status: 'waiting',
    wait: {
      text: 'Next release',
      at: 100,
      wake: { watches: [], automations: [], checkBack: { firedAt: 2000 }, considerPlanned: true }
    }
  })
  expect(botItemWaitWakeLine(item, englishTranslate)).toBe('Checked back once · No active watch')
})

it('qualifies a pending check-back while the owning bot is paused', () => {
  const item = makeTestBotItem(1, {
    status: 'waiting',
    wait: {
      text: 'Next release',
      at: 100,
      wake: {
        watches: [],
        automations: [],
        checkBack: { dueAt: 1000, botPaused: true },
        considerPlanned: true
      }
    }
  })
  expect(botItemWaitWakeLine(item, englishTranslate)).toBe(
    'Note only · One check-back after 3 days once the bot resumes'
  )
})

it('lists remaining enabled automation labels beside a hover heading and PR watches', () => {
  const item = makeTestBotItem(1, {
    status: 'waiting',
    wait: {
      text: 'CI and Slack',
      at: 100,
      wake: {
        watches: ['acme/app#123'],
        automations: ['auto-1', 'auto-2']
      }
    },
    links: [
      { kind: 'automation', ref: 'auto-1', name: 'CI checks', active: true },
      { kind: 'automation', ref: 'auto-2', name: 'Slack reply', active: true }
    ]
  })
  expect(botItemWaitActiveWakeTexts(item, englishTranslate)).toEqual([
    'Watching PR #123',
    'CI checks',
    'Slack reply'
  ])
  expect(
    botItemWaitActiveWakeTexts(item, englishTranslate, { excludeAutomation: 'auto-1' })
  ).toEqual(['Watching PR #123', 'Slack reply'])
})
