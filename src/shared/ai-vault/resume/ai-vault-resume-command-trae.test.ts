import { expect, it } from 'vitest'
import { buildAiVaultResumeCommand, traeHomeFromAccountHome } from './ai-vault-resume-command'

it('pins the recorded Trae CLI home in a copied resume command', () => {
  const command = buildAiVaultResumeCommand({
    agent: 'trae',
    sessionId: '01a17c7f-6f58-7a73-b87a-a8702ff2da17',
    cwd: null,
    platform: 'linux',
    traeHome: '/home/user/.trae/cli'
  })
  expect(command).toContain("TRAECLI_HOME='/home/user/.trae/cli'")
  expect(command).toContain("traecli resume '01a17c7f-6f58-7a73-b87a-a8702ff2da17'")
})

it('reads only a legacy TRAECLI_HOME account binding', () => {
  expect(traeHomeFromAccountHome({ variable: 'TRAECLI_HOME', path: '/home/user/.trae/cli' })).toBe(
    '/home/user/.trae/cli'
  )
  expect(traeHomeFromAccountHome({ variable: 'CODEX_HOME', path: '/home/user/.codex' })).toBeNull()
})
