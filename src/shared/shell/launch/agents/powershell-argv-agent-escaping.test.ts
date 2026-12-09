import { describe, expect, it } from 'vitest'
import { buildAgentStartupPlan } from '../../../agent-launch/startup/tui-agent-startup'
import type { TuiAgent } from '../../../agent-launch/catalog/tui-agent'
import { getPowerShellAgentWrappers } from './powershell-agent-wrappers'
import {
  getPowerShellArgvAgentNames,
  getPowerShellGateAgentAliases,
  isPowerShellEscapedArgvAgent
} from './powershell-argv-agent-escaping'

describe('PowerShell argv agent escaping', () => {
  // Why: Windows PowerShell 5.1 splits these prompts at an inner quote unless the args go through __OrcaEscapeNativeArgs (#61481).
  it.each<[TuiAgent, string]>([
    ['gemini', 'gemini'],
    ['droid', 'droid'],
    ['opencode', 'opencode'],
    ['copilot', 'copilot'],
    ['cursor', 'cursor-agent'],
    ['pi', 'pi'],
    ['omp', 'omp'],
    ['grok', 'grok'],
    ['devin', 'devin'],
    ['antigravity', 'agy'],
    ['mimo-code', 'mimo'],
    ['minimax-code', 'mcode'],
    ['trae', 'traecli'],
    ['qoder', 'qodercli']
  ])('covers %s, typed as %s', (agent, command) => {
    expect(isPowerShellEscapedArgvAgent(agent)).toBe(true)
    expect(getPowerShellArgvAgentNames()).toContain(command)
  })

  it.each<[TuiAgent, string]>([
    ['claude', 'claude'],
    ['codex', 'codex'],
    ['aider', 'aider'],
    ['kimi', 'kimi'],
    ['hermes', 'hermes'],
    ['claude-agent-teams', 'orca']
  ])('leaves %s to its own wrapper or to typed delivery', (agent, command) => {
    expect(isPowerShellEscapedArgvAgent(agent)).toBe(false)
    expect(getPowerShellArgvAgentNames()).not.toContain(command)
  })

  it('changes no line the plan hands to readers of the launch command', () => {
    const line = (shell: 'powershell' | 'cmd' | 'posix', prompt: string): string | undefined =>
      buildAgentStartupPlan({
        agent: 'gemini',
        prompt,
        cmdOverrides: {},
        platform: shell === 'posix' ? 'darwin' : 'win32',
        shell
      })?.launchCommand
    expect(line('powershell', 'say hello')).toBe("gemini --prompt-interactive 'say hello'")
    expect(line('powershell', 'say "hello" now')).toBe(
      'gemini --prompt-interactive \'say "hello" now\''
    )
    expect(line('cmd', 'say hello')).toBe('gemini --prompt-interactive "say hello"')
    expect(line('posix', 'say hello')).toBe("gemini --prompt-interactive 'say hello'")
  })

  it('defines the aliases for the setup gate only, after the escaping they call', () => {
    const aliases = getPowerShellGateAgentAliases()
    expect(aliases).toContain('$a = @(__OrcaEscapeNativeArgs $e.Source $args)')
    expect(aliases).toContain(`'${getPowerShellArgvAgentNames().join(' ')}' -split ' '`)
    // Panes load these wrappers at start; nothing global for an agent may be added there.
    expect(getPowerShellAgentWrappers()).not.toContain('__OrcaAgent')
    expect(getPowerShellAgentWrappers()).toContain('function Global:__OrcaEscapeNativeArgs')
  })
})
