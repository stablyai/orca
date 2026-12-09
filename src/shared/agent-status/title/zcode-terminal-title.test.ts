import { describe, expect, it } from 'vitest'
import { getAgentLabel } from './agent-title-identity'
import { agentForNativeFrame, agentForOwnerSuffix } from './agent-title-name-anchoring'
import {
  getAgentLabel as getTerminalAgentLabel,
  resolveExplicitTerminalTitleAgentType,
  resolveTerminalTitleAgentType
} from './terminal-title-agent-type'

describe('ZCode terminal titles', () => {
  it.each(['⠋ ZCode', 'ZCode ready', 'ZCode - action required'])(
    'classifies synthesized ZCode title %s without falling back to Claude Code',
    (title) => {
      expect(getAgentLabel(title)).toBe('ZCode')
      expect(getTerminalAgentLabel(title)).toBe('ZCode')
      expect(resolveTerminalTitleAgentType(title)).toBe('zcode')
      expect(resolveExplicitTerminalTitleAgentType(title)).toBe('zcode')
    }
  )

  it('anchors ZCode in native frames and owner suffixes', () => {
    expect(agentForNativeFrame('ZCode: fix parser')).toBe('zcode')
    expect(agentForOwnerSuffix('zcode')).toBe('zcode')
    expect(resolveExplicitTerminalTitleAgentType('ZCode: fix parser')).toBe('zcode')
    expect(resolveExplicitTerminalTitleAgentType('repo - zcode')).toBe('zcode')
  })
})
