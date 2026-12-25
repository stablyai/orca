import { describe, expect, it } from 'vitest'
import type { StructuredAgentContextUsage } from '../agent-session/conversation-context/structured-agent-session-context-usage'
import {
  formatContextTokenCount,
  formatContextTokenCountFixed,
  summarizeContextUsage
} from './native-chat-context-usage-summary'

function summarize(usage: Partial<StructuredAgentContextUsage>) {
  return summarizeContextUsage({
    usedTokens: 100,
    windowTokens: 1_000,
    percentage: 10,
    estimated: false,
    categories: [],
    ...usage
  })
}

describe('formatContextTokenCount', () => {
  it('picks the unit after rounding, so just under a million reads 1M', () => {
    expect(formatContextTokenCount(999)).toBe('999')
    expect(formatContextTokenCount(18_640)).toBe('18.6k')
    expect(formatContextTokenCount(999_949)).toBe('999.9k')
    expect(formatContextTokenCount(999_950)).toBe('1M')
    expect(formatContextTokenCount(1_000_000)).toBe('1M')
  })

  it('keeps the trailing zero only in the fixed form', () => {
    expect(formatContextTokenCount(512_000)).toBe('512k')
    expect(formatContextTokenCountFixed(512_000)).toBe('512.0k')
    expect(formatContextTokenCountFixed(999_950)).toBe('1.0M')
    expect(formatContextTokenCountFixed(400)).toBe('400')
  })
})

describe('summarizeContextUsage', () => {
  it('orders rows by category, whatever their sizes or the provider order', () => {
    const { rows } = summarize({
      categories: [
        { id: 'mcp_tools_deferred', name: 'MCP tools (deferred)', tokens: 900, deferred: true },
        { id: 'free_space', name: 'Free space', tokens: 800 },
        { id: 'autocompact_buffer', name: 'Autocompact buffer', tokens: 100 },
        { id: 'mcp_instructions', name: 'MCP instructions', tokens: 9 },
        { id: 'mcp_tools', name: 'MCP tools', tokens: 1 },
        { name: 'Brand new group', tokens: 5 },
        { id: 'other', name: 'Unspecified', tokens: 6 },
        { id: 'plugins', name: 'Plugins', tokens: 1 },
        { id: 'custom_agents', name: 'Custom agents', tokens: 1 },
        { id: 'subagents', name: 'Subagents', tokens: 2 },
        { id: 'memory_files', name: 'Memory files', tokens: 3 },
        { id: 'user_rules', name: 'Rules', tokens: 4 },
        { id: 'skills', name: 'Skills', tokens: 0 },
        { id: 'system_tools', name: 'System tools', tokens: 30 },
        { id: 'system_prompt', name: 'System prompt', tokens: 10 },
        { id: 'messages', name: 'Messages', tokens: 20 }
      ]
    })
    expect(rows.map((row) => [row.name, row.kind, row.slot])).toEqual([
      ['Messages', 'used', 'messages'],
      ['System prompt', 'used', 'system-prompt'],
      ['System tools', 'used', 'system-tools'],
      ['Rules', 'used', 'rules'],
      ['Memory files', 'used', 'rules'],
      ['Subagents', 'used', 'agents'],
      ['Custom agents', 'used', 'agents'],
      ['Plugins', 'used', 'plugins'],
      ['Unspecified', 'used', 'other'],
      ['Brand new group', 'used', 'other'],
      ['MCP tools', 'used', 'mcp'],
      ['MCP instructions', 'used', 'mcp'],
      ['Autocompact buffer', 'buffer', 'other'],
      ['Free space', 'free', 'other'],
      ['MCP tools (deferred)', 'deferred', 'other']
    ])
  })

  it('reads an older provider, which names categories without ids', () => {
    const { rows } = summarize({
      categories: [
        { name: 'Free space', tokens: 850 },
        { name: 'Autocompact buffer', tokens: 50 },
        { name: 'Messages', tokens: 100 }
      ]
    })
    expect(rows.map((row) => [row.id, row.name, row.kind])).toEqual([
      [undefined, 'Messages', 'used'],
      [undefined, 'Autocompact buffer', 'buffer'],
      [undefined, 'Free space', 'free']
    ])
  })

  it('fills in used and free rows only where the provider lists none', () => {
    expect(summarize({}).rows).toEqual([
      { id: 'used', name: 'Used', tokens: 100, percentage: 10, kind: 'used', slot: 'other' },
      {
        id: 'free_space',
        name: 'Free space',
        tokens: 900,
        percentage: 90,
        kind: 'free',
        slot: 'other'
      }
    ])
    const withBuffer = summarize({
      categories: [
        { id: 'messages', name: 'Messages', tokens: 100 },
        { id: 'compact_buffer', name: 'Compact buffer', tokens: 200 }
      ]
    })
    expect(withBuffer.rows.map((row) => [row.id, row.tokens])).toEqual([
      ['messages', 100],
      ['compact_buffer', 200],
      ['free_space', 700]
    ])
    // Past the window there is no free space to show, and without a window none to compute.
    expect(summarize({ usedTokens: 1_030 }).rows.map((row) => row.id)).toEqual(['used'])
    expect(summarize({ usedTokens: null, windowTokens: null }).rows).toEqual([])
  })

  it('carries children and the estimated mark through', () => {
    const children = [{ name: 'run_command', tokens: 60 }]
    const childrenRest = { count: 3, tokens: 40 }
    const summary = summarize({
      breakdownEstimated: true,
      categories: [{ id: 'system_tools', name: 'Tools', tokens: 100, children, childrenRest }]
    })
    expect(summary.breakdownEstimated).toBe(true)
    expect(summary.rows[0]).toMatchObject({ children, childrenRest })
  })

  it('splits the cache only from a measurement, to percentages that add up to 100', () => {
    const cache = (cacheReadTokens: number, freshInputTokens: number) =>
      summarize({
        lastRequest: { kind: 'measured', cacheReadTokens, freshInputTokens, capturedAt: 1 }
      }).cache
    expect(cache(255_100, 5_700)).toEqual({
      reusedTokens: 255_100,
      freshTokens: 5_700,
      reusedPercent: 97.8,
      freshPercent: 2.2
    })
    expect(cache(1, 2)).toMatchObject({ reusedPercent: 33.3, freshPercent: 66.7 })
    expect(cache(0, 10)).toMatchObject({ reusedPercent: 0, freshPercent: 100 })
    expect(cache(0, 0)).toBeNull()
    expect(summarize({ lastRequest: { kind: 'unknown', capturedAt: 1 } }).cache).toBeNull()
    expect(summarize({}).cache).toBeNull()
  })
})
