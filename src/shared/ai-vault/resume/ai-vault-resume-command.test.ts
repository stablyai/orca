import { describe, expect, it } from 'vitest'
import { buildAiVaultResumeCommand } from './ai-vault-resume-command'

describe('zen resume command', () => {
  it('passes the bare session id through, which zen resolves against its stores', () => {
    const command = buildAiVaultResumeCommand({
      agent: 'zen',
      sessionId: '20261203-163211',
      cwd: '/work',
      platform: 'darwin'
    })

    expect(command).toBe("cd '/work' && zen --resume '20261203-163211'")
  })
})
