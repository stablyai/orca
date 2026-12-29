import { expect, it } from 'vitest'
import {
  botWorkCardComputer,
  mergeBotWorkIntros,
  withoutBotWorkSettingsLinks,
  type BotWorkIntro
} from './bot-work-intro'

// Every message to a chat app passes here on the main thread; a quadratic pattern froze it for seconds.
it('takes the settings links out of a very long text without freezing', () => {
  const brackets = '['.repeat(150_000)
  expect(withoutBotWorkSettingsLinks(`[Bot settings](bot-settings:questions) ${brackets}`)).toBe(
    `Bot settings ${brackets}`
  )
}, 5_000)

// Else the switches a person changes from the card are another computer's, and their bots go on as before.
it('opens the settings of the computer whose bots the card is about, also once this one waits with it', () => {
  const hosts = new Map<string, BotWorkIntro>([
    ['local', []],
    ['server', 'card']
  ])
  const hasBots = (host: string) => host === 'server'
  expect(botWorkCardComputer(hosts, () => true)).toBe('server')

  const after = new Map([...hosts, ...mergeBotWorkIntros(hosts).owed])
  expect(after.get('local')).toBe('card')
  expect(botWorkCardComputer(after, hasBots)).toBe('server')
  expect(botWorkCardComputer(after, () => true)).toBe('local')
})
