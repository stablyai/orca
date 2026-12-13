import { describe, expect, it } from 'vitest'
import { makeTestBot } from './bot.test-fixture'
import { normalizePersistedBots } from '../bot-types'
import { BotSchema } from './bot-record-schemas'

describe('persisted bot folder names', () => {
  it('keeps a bot whose home folder was renamed to a non-ASCII name', () => {
    const saved = [makeTestBot({ folder: '沈聽晚-shen-tingwan' })]
    const [loaded] = normalizePersistedBots(saved)
    expect(loaded?.folder).toBe('沈聽晚-shen-tingwan')
  })

  it('still rejects path separators, traversal and dot segments', () => {
    for (const folder of ['../escape', 'a/b', 'a\\b', '..', '.', '白-..', '-x', 'x-']) {
      expect(BotSchema.safeParse(makeTestBot({ folder })).success, folder).toBe(false)
    }
  })

  it('still accepts the folder names new bots get', () => {
    for (const folder of ['reviewer', 'pr-reviewer-2', 'con-bot']) {
      expect(BotSchema.safeParse(makeTestBot({ folder })).success, folder).toBe(true)
    }
  })
})
