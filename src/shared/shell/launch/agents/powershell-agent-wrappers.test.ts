import { describe, expect, it } from 'vitest'
import { buildAgentStartupPlan } from '../../../agent-launch/startup/tui-agent-startup'
import type { TuiAgent } from '../../../agent-launch/catalog/tui-agent'
import {
  getPowerShellAgentWrappers,
  getPowerShellArgvAgentNames
} from './powershell-agent-wrappers'

function launchLine(agent: TuiAgent, shell: 'powershell' | 'cmd' | 'posix', prompt: string) {
  return buildAgentStartupPlan({
    agent,
    prompt,
    cmdOverrides: {},
    platform: shell === 'posix' ? 'darwin' : 'win32',
    shell
  })?.launchCommand
}

describe('PowerShell argv agent wrappers', () => {
  // Why: Windows PowerShell 5.1 splits these prompts at an inner quote unless the command goes through __OrcaEscapeNativeArgs (#61481).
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
  ])('wraps the command Orca types for %s', (agent, command) => {
    expect(launchLine(agent, 'powershell', 'say "hello there" now')).toContain(`${command} `)
    expect(getPowerShellArgvAgentNames()).toContain(command)
  })

  it.each<[TuiAgent, string]>([
    ['claude', 'claude'],
    ['codex', 'codex'],
    ['aider', 'aider'],
    ['kimi', 'kimi'],
    ['hermes', 'hermes'],
    ['claude-agent-teams', 'orca']
  ])('leaves %s to its own wrapper or to typed delivery', (_agent, command) => {
    expect(getPowerShellArgvAgentNames()).not.toContain(command)
  })

  it('changes no typed launch line', () => {
    expect(launchLine('gemini', 'powershell', 'say hello')).toBe(
      "gemini --prompt-interactive 'say hello'"
    )
    expect(launchLine('gemini', 'cmd', 'say hello')).toBe('gemini --prompt-interactive "say hello"')
    expect(launchLine('gemini', 'posix', 'say hello')).toBe(
      "gemini --prompt-interactive 'say hello'"
    )
    expect(launchLine('gemini', 'powershell', 'say "hello" now')).toBe(
      'gemini --prompt-interactive \'say "hello" now\''
    )
  })

  it('defines the aliases on Windows only, after the escaping they call', () => {
    const wrappers = getPowerShellAgentWrappers()
    expect(wrappers.indexOf('function Global:__OrcaEscapeNativeArgs')).toBeGreaterThan(-1)
    expect(wrappers.indexOf('function Global:__OrcaEscapeNativeArgs')).toBeLessThan(
      wrappers.indexOf('function Global:__OrcaAgent')
    )
    expect(wrappers).toContain("if ($env:OS -eq 'Windows_NT') {")
    expect(wrappers).toContain('$a = @(__OrcaEscapeNativeArgs $e.Source $args)')
  })
})
