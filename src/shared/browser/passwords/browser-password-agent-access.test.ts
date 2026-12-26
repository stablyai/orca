import { describe, expect, it } from 'vitest'
import { readBrowserPasswordAgentAccess } from './browser-password-agent-access'

describe('readBrowserPasswordAgentAccess', () => {
  it('refuses an allow list with a hole in it', () => {
    const callers: unknown[] = []
    callers[1] = { kind: 'bot', botId: 'bot-1' }
    expect(readBrowserPasswordAgentAccess({ mode: 'allow', callers })).toBeNull()
  })
})
