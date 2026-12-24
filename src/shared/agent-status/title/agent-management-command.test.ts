import { describe, expect, it } from 'vitest'
import { resolveTabAgentFromSignals } from '../identity/tab-agent-from-signals'
import type { TerminalAgent } from '../identity/terminal-agent'
import { agentOfManagementCommand } from './agent-management-command'

const tabLogo = (title: string, processAgent: TerminalAgent | null = null) =>
  resolveTabAgentFromSignals({
    title,
    processAgent,
    hasObservedAgentSignal: false,
    isRemote: true,
    hookAgent: null
  })

// Regression: a prompt or task read as a management command hides a running agent.
describe('tab logo for a title that names a command', () => {
  it.each<[string, TerminalAgent]>([
    ['openclaw gateway status', 'openclaw'],
    ['claude --version', 'claude'],
    ['claude mcp list', 'claude']
  ])('is none for %s, also when the program is read', (title, agent) => {
    expect(tabLogo(title)).toBeNull()
    expect(tabLogo(title, agent)).toBeNull()
  })

  it('stays when the title goes on after the command', () => {
    expect(tabLogo('codex login page redesign', 'codex')).toBe('codex')
  })
})

describe('typed management command', () => {
  it('may have any arguments after its subcommand', () => {
    expect(agentOfManagementCommand('openclaw logs --limit 50')).toBe('openclaw')
    expect(agentOfManagementCommand('claude --model opus mcp list')).toBe('claude')
  })

  it.each([
    'claude version',
    'claude "" mcp list',
    'claude --resume',
    'claude --name "x mcp list"',
    'openclaw status && openclaw',
    'codex resume --last',
    'codex exec hi'
  ])('is not %s', (line) => expect(agentOfManagementCommand(line)).toBeNull())
})
