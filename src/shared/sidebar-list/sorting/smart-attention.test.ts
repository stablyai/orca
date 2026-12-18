import { describe, expect, it } from 'vitest'
import { AGENT_STATUS_STALE_AFTER_MS } from '../../agent-status/contracts/agent-status-freshness'
import type { AgentStatusEntry } from '../../agent-status/contracts/agent-status-types'
import { hasFreshAttributedAgentStatus, IDLE, resolveAttention } from './smart-attention'

const OLD = 1_000
const NOW = OLD + AGENT_STATUS_STALE_AFTER_MS + 1
const LEAF_ID = '00000000-0000-4000-8000-000000000001'
const PANE_KEY = `tab-1:${LEAF_ID}`

function entry(overrides: Partial<AgentStatusEntry> = {}): AgentStatusEntry {
  return {
    paneKey: PANE_KEY,
    state: 'waiting',
    prompt: '',
    updatedAt: OLD,
    stateStartedAt: OLD,
    stateHistory: [],
    ...overrides
  }
}

describe('smart attention live-PTY waiting freshness', () => {
  it('keeps waiting and blocked live-PTY panes in Needs you past the age gate', () => {
    for (const state of ['waiting', 'blocked'] as const) {
      expect(
        resolveAttention([{ kind: 'hook', entry: entry({ state }), hasLivePty: true }], NOW)
      ).toEqual({ cls: 1, attentionTimestamp: OLD })
      expect(
        resolveAttention([{ kind: 'hook', entry: entry({ state }), hasLivePty: false }], NOW)
      ).toEqual(IDLE)
    }
  })

  it('still ages out working and restored rows', () => {
    expect(
      resolveAttention(
        [{ kind: 'hook', entry: entry({ state: 'working' }), hasLivePty: true }],
        NOW
      )
    ).toEqual({ cls: 4, attentionTimestamp: OLD })
    expect(
      resolveAttention(
        [
          {
            kind: 'hook',
            entry: entry({ state: 'waiting', restoredUnconfirmed: true }),
            hasLivePty: true
          }
        ],
        NOW
      )
    ).toEqual(IDLE)
  })

  it('counts a fresh attributed waiting row during cold-start detection with a live PTY', () => {
    const rows = new Map([[PANE_KEY, entry()]])
    const tabs = { worktree: [{ id: 'tab-1', title: '' }] }
    expect(hasFreshAttributedAgentStatus(rows, NOW, tabs, { 'tab-1': ['pty-1'] })).toBe(true)
    expect(hasFreshAttributedAgentStatus(rows, NOW, tabs, {})).toBe(false)
  })
})
