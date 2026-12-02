import { describe, expect, it } from 'vitest'
import type { AgentSessionSlashCommand } from '../agent-session-wire'
import { structuredSessionSlashCommands } from './structured-agent-session-slash-menu'

const CONVERSATION_COMMANDS = ['clear', 'compact'] as const

function names(rows: readonly { name: string }[]): string[] {
  return rows.map((row) => row.name)
}

describe('/new in the picker', () => {
  it('offers a host-owned new row for pi and codex where clear is available', () => {
    for (const agent of ['pi', 'codex']) {
      const rows = structuredSessionSlashCommands(agent, CONVERSATION_COMMANDS, undefined)
      expect(rows.filter((row) => row.name === 'new')).toEqual([
        { name: 'new', description: 'Start a new chat', orcaOwned: true }
      ])
    }
  })

  it('never offers new where the host cannot run clear', () => {
    expect(names(structuredSessionSlashCommands('pi', [], undefined))).not.toContain('new')
    expect(names(structuredSessionSlashCommands('pi', ['compact'], undefined))).not.toContain('new')
    expect(names(structuredSessionSlashCommands('pi', undefined, undefined))).not.toContain('new')
  })

  it('never offers new to an agent that parses its own slash commands', () => {
    for (const agent of ['claude', 'openclaude', 'opencode', 'opencode2', 'grok', 'cursor']) {
      expect(
        names(structuredSessionSlashCommands(agent, CONVERSATION_COMMANDS, undefined))
      ).not.toContain('new')
    }
  })

  it('does not duplicate new when the agent reports one', () => {
    const reported: AgentSessionSlashCommand[] = [
      { name: 'new', kind: 'command', description: 'Agent new' },
      { name: 'compact', kind: 'command' }
    ]
    const rows = structuredSessionSlashCommands('pi', CONVERSATION_COMMANDS, reported)
    expect(rows.filter((row) => row.name === 'new')).toHaveLength(1)
    expect(rows.find((row) => row.name === 'new')).toMatchObject({
      description: 'Start a new chat',
      orcaOwned: true
    })
  })
})

describe('codex picker rows are unchanged', () => {
  it('keeps the orca-owned rows first and the clear row text intact', () => {
    const rows = structuredSessionSlashCommands(
      'codex',
      CONVERSATION_COMMANDS,
      undefined,
      false,
      true,
      true
    )
    expect(rows.map(({ name, description }) => ({ name, description }))).toEqual([
      { name: 'plan', description: 'Switch to Plan mode' },
      { name: 'default', description: 'Switch to Build mode' },
      { name: 'mcp', description: 'Manage MCP servers' },
      { name: 'new', description: 'Start a new chat' },
      { name: 'model', description: 'Choose the model' },
      { name: 'effort', description: 'Choose reasoning effort' },
      { name: 'clear', description: 'Clear conversation context' },
      { name: 'compact', description: 'Compact conversation context' },
      { name: 'goal', description: 'Set or view the goal' }
    ])
  })
})
