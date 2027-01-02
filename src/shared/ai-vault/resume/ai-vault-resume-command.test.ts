import { expect, it } from 'vitest'
import {
  tokenizeStartupCommand,
  type AgentStartupShell
} from '../../agent-launch/startup/tui-agent-startup-shell'
import { buildAiVaultResumeCommand } from './ai-vault-resume-command'
import { buildAiVaultLocalResumeStartup } from './ai-vault-resume-startup'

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

it('resumes a Hermes history row with one selector for its saved profile', () => {
  const session = {
    agent: 'hermes',
    sessionId: 'session1',
    cwd: null,
    codexHome: null,
    filePath: '/home/dev/.hermes/profiles/personal/state.db#session1'
  } as const
  const startup = buildAiVaultLocalResumeStartup({
    session,
    host: { platform: 'linux', codexHome: null, liveShell: 'posix' },
    settings: { agentDefaultArgs: { hermes: '--profile work --model fast -p other' } },
    embedCwd: false
  })
  const parsed = tokenizeStartupCommand(startup.command, 'posix')
  expect(parsed.ok && parsed.tokens).toEqual([
    'hermes',
    '--tui',
    '--profile',
    'personal',
    '--model',
    'fast',
    '--resume',
    'session1'
  ])

  expect(
    buildAiVaultResumeCommand({
      ...session,
      platform: 'linux',
      commandOverride: 'A=1 hermes --accept-hooks --profile=work --model "fast model"',
      resumeFilePath: session.filePath
    })
  ).toBe('A=1 hermes --accept-hooks --profile=personal --model "fast model" --resume \'session1\'')
})
