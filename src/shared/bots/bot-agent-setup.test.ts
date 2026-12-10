import { describe, expect, it } from 'vitest'
import { botOnSetup } from './bot-agent-setup'

describe('botOnSetup', () => {
  const bot = { agent: 'claude' as const, agentCopy: 'claude.work' }

  it('drops the copy when the setup names another agent', () => {
    expect(botOnSetup(bot, { agent: 'codex' }).agentCopy).toBeUndefined()
  })

  it('keeps the copy when the setup stays on its agent', () => {
    expect(botOnSetup(bot, { agent: 'claude' }).agentCopy).toBe('claude.work')
  })
})
