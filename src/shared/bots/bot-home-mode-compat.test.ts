import { expect, it } from 'vitest'
import { makeTestBot } from './bot.test-fixture'
import { normalizePersistedBots, splitBotsByOlderBuildSupport } from '../bot-types'
import { botHomeMode } from './bot-record-schemas'

it('saves a bot on a CLI-only agent where an older build, after a rollback, cannot drop it', () => {
  const nativeBot = makeTestBot({ id: 'bot-claude', agent: 'claude', homeMode: 'cli' })
  const cliOnlyBot = makeTestBot({ id: 'bot-aider', agent: 'aider', homeMode: 'cli' })

  const { readable, newer } = splitBotsByOlderBuildSupport([nativeBot, cliOnlyBot])

  expect(readable.map((bot) => bot.id)).toEqual(['bot-claude'])
  expect(newer.map((bot) => bot.id)).toEqual(['bot-aider'])
})

it('opens Home in the UI for a bot saved before homeMode existed', () => {
  const saved = JSON.parse(JSON.stringify(makeTestBot({ id: 'bot-old' })))
  delete saved.homeMode

  const [loaded] = normalizePersistedBots([saved])

  expect(loaded?.homeMode).toBeUndefined()
  expect(botHomeMode(loaded!)).toBe('ui')
})

it('reads a malformed homeMode as unset rather than losing the whole bot', () => {
  const saved = { ...JSON.parse(JSON.stringify(makeTestBot({ id: 'bot-odd' }))), homeMode: 'tui' }

  const [loaded] = normalizePersistedBots([saved])

  expect(loaded?.id).toBe('bot-odd')
  expect(loaded?.homeMode).toBeUndefined()
  expect(botHomeMode(loaded!)).toBe('ui')
})

it('keeps a saved CLI homeMode through a save and load', () => {
  const saved = JSON.parse(JSON.stringify(makeTestBot({ id: 'bot-cli', homeMode: 'cli' })))

  const [loaded] = normalizePersistedBots([saved])

  expect(loaded?.homeMode).toBe('cli')
  expect(botHomeMode(loaded!)).toBe('cli')
})
