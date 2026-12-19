import { describe, expect, it } from 'vitest'
import { isMcpFileAgent, isMcpServerAgentOn } from './mcp-servers'

const NO_AGENT_FILES = { grok: false, cursor: false, droid: false, antigravity: false } as const

describe('isMcpServerAgentOn', () => {
  it('treats unconsented file-based agents as off even when agentsOff is empty', () => {
    expect(isMcpFileAgent('antigravity')).toBe(true)
    expect(isMcpFileAgent('claude')).toBe(false)

    expect(isMcpServerAgentOn([], 'claude', NO_AGENT_FILES)).toBe(true)
    expect(isMcpServerAgentOn([], 'codex', NO_AGENT_FILES)).toBe(true)
    expect(isMcpServerAgentOn([], 'antigravity', NO_AGENT_FILES)).toBe(false)
    expect(isMcpServerAgentOn([], 'cursor', NO_AGENT_FILES)).toBe(false)
    expect(isMcpServerAgentOn([], 'grok', NO_AGENT_FILES)).toBe(false)
    expect(isMcpServerAgentOn([], 'droid', NO_AGENT_FILES)).toBe(false)
    // Older hosts may omit newer file-agent keys; treat absent keys as unconsented.
    const olderHostFiles = { grok: false, cursor: false, droid: false }
    expect(isMcpServerAgentOn([], 'antigravity', olderHostFiles)).toBe(false)
  })

  it('requires both file consent and absence from agentsOff, honoring normalized ids', () => {
    const allowed = { ...NO_AGENT_FILES, antigravity: true, cursor: true }

    expect(isMcpServerAgentOn([], 'antigravity', allowed)).toBe(true)
    expect(isMcpServerAgentOn([], 'cursor', allowed)).toBe(true)
    expect(isMcpServerAgentOn(['antigravity'], 'antigravity', allowed)).toBe(false)
    expect(isMcpServerAgentOn(['claude'], 'claude', allowed)).toBe(false)
    expect(isMcpServerAgentOn(['opencode'], 'opencode2', allowed)).toBe(false)
    expect(isMcpServerAgentOn([], 'opencode2', allowed)).toBe(true)
  })
})
