import { expect, it } from 'vitest'
import type { AgentStartupShell } from '../../agent-launch/startup/tui-agent-startup-shell'
import { buildAiVaultResumeCommand } from './ai-vault-resume-command'

it('runs a quoted AI Vault fallback head through the call operator on PowerShell only (#62791)', () => {
  const quoted = '"C:\\Program Files\\Vendor\\agent.exe" --model fast'
  const fallback = (shell: AgentStartupShell) =>
    buildAiVaultResumeCommand({
      agent: 'claude',
      sessionId: 'abc',
      cwd: null,
      platform: 'win32',
      commandOverride: quoted,
      shell
    })
  expect(fallback('powershell')).toContain(`& ${quoted} `)
  expect(fallback('cmd')).not.toContain('&')
})
