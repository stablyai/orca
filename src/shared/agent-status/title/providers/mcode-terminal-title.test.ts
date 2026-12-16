import { describe, expect, it } from 'vitest'
import { detectAgentStatusFromTitle } from '../agent-title-status'
import { getAgentLabel } from '../agent-title-identity'
import {
  getAgentLabel as getTerminalAgentLabel,
  resolveExplicitTerminalTitleAgentType,
  resolveTerminalTitleAgentType
} from '../terminal-title-agent-type'

// Titles captured from mcode 0.8.3; another agent's task text ending in `| MCode` must keep its owner.
describe('MiniMax Code terminal titles', () => {
  it.each([
    ['Working | mcode-ws | MCode', 'minimax-code', 'working'],
    ['Ready | mcode-ws | MCode', 'minimax-code', 'idle'],
    ['Needs approval | fix the codex bug | MCode', 'minimax-code', 'permission'],
    ['Needs login | mcode-ws (mvs_944e) | MCode', 'minimax-code', 'permission'],
    ['Working | claude: fix the parser | MCode', 'minimax-code', 'working'],
    ['Done | fix a/b | MCode', 'minimax-code', 'idle'],
    ['⠋ Compare tools | MCode', 'claude', 'working'],
    ['OC | ⠋ fix | MCode', 'opencode', 'working'],
    ['OC | Working | MCode', 'opencode', 'idle'],
    ['. Claude fix | MCode', 'claude', 'working'],
    ['Needs login | MCode', null, null],
    ['MCode', null, null],
    ['mcode-ws | MCode', null, null],
    ['constructor | MCode', null, null],
    ['Review MCode | notes', null, null]
  ] as const)('%s', (title, agent, status) => {
    const label = agent === 'minimax-code' ? 'MiniMax Code' : null
    if (label) {
      expect(getAgentLabel(title)).toBe(label)
      expect(getTerminalAgentLabel(title)).toBe(label)
      expect(resolveExplicitTerminalTitleAgentType(title)).toBe(agent)
    }
    expect(resolveTerminalTitleAgentType(title)).toBe(agent)
    expect(detectAgentStatusFromTitle(title)).toBe(status)
  })

  it.each([
    ['MiniMax Code', 'MiniMax Code', 'minimax-code'],
    ['⠋ Fix MiniMax Code parser', 'Claude Code', 'claude'],
    ['Fix MiniMax Code parser', null, null]
  ] as const)('%s keeps its title owner', (title, label, agent) => {
    expect(getAgentLabel(title)).toBe(label)
    expect(getTerminalAgentLabel(title)).toBe(label)
    expect(resolveTerminalTitleAgentType(title)).toBe(agent)
  })
})
