import { describe, expect, it } from 'vitest'
import { detectAgentStatusFromTitle } from '../agent-title-status'
import { getAgentLabel } from '../agent-title-identity'
import {
  getAgentLabel as getTerminalAgentLabel,
  resolveExplicitTerminalTitleAgentType,
  resolveTerminalTitleAgentType
} from '../terminal-title-agent-type'

// Titles captured from mcode 0.8.3; an MCode-named session or task must not claim the pane.
describe('MiniMax Code terminal titles', () => {
  it.each([
    ['Working | mcode-ws | MCode', 'minimax-code', 'working'],
    ['Ready | mcode-ws | MCode', 'minimax-code', 'idle'],
    ['Needs approval | fix the codex bug | MCode', 'minimax-code', 'permission'],
    ['Needs login | mcode-ws (mvs_944e) | MCode', 'minimax-code', 'permission'],
    ['ssh dev | Working | api | MCode', 'minimax-code', 'working'],
    ['Review MCode | notes', null, null],
    ['MCode docs', null, null]
  ] as const)('%s', (title, agent, status) => {
    expect(resolveExplicitTerminalTitleAgentType(title)).toBe(agent)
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
