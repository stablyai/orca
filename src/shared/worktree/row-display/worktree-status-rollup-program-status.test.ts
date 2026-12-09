import { describe, expect, it } from 'vitest'
import {
  applyAgentPaneActivityFlags,
  createAgentPaneActivityFlags,
  rankWorktreeStatus
} from './worktree-status-rollup'
import { liveAgentStatusOf } from '../../sidebar-list/feed-facts/workspace-activity-facts'
import { AGENT_STATUS_STALE_AFTER_MS } from '../../agent-status/contracts/agent-status-freshness'
import { botOthersWorkScope, readersWorktreeStatus } from '../../bots/bot-others-work'

describe('worktree status rollup with OSC 7501 program-status attention', () => {
  it('promotes a working row with a blocked programStatus facet to permission', () => {
    const flags = createAgentPaneActivityFlags()
    applyAgentPaneActivityFlags(flags, {
      state: 'working',
      programStatus: {
        state: 'blocked',
        kind: 'permission',
        message: 'Approve Bash: git status',
        observedAt: 1_000
      }
    })
    expect(flags.hasPermission).toBe(true)
    expect(rankWorktreeStatus('active', flags)).toBe('permission')
  })

  it('ignores turn-scoped blocked facets on done rows while promoting auth blocks', () => {
    const turnScoped = createAgentPaneActivityFlags()
    applyAgentPaneActivityFlags(turnScoped, {
      state: 'done',
      programStatus: { state: 'blocked', kind: 'permission', observedAt: 1_000 }
    })
    expect(turnScoped.hasPermission).toBe(false)
    expect(rankWorktreeStatus('active', turnScoped)).toBe('done')

    const authBlock = createAgentPaneActivityFlags()
    applyAgentPaneActivityFlags(authBlock, {
      state: 'done',
      programStatus: { state: 'blocked', kind: 'auth', observedAt: 1_000 }
    })
    expect(authBlock.hasPermission).toBe(true)
    expect(rankWorktreeStatus('active', authBlock)).toBe('permission')
  })

  it('reports permission from liveAgentStatusOf while a working or monitoring row is facet-blocked', () => {
    expect(
      liveAgentStatusOf({
        state: 'working',
        programStatus: { state: 'blocked', kind: 'permission', observedAt: 1_000 }
      })
    ).toBe('permission')
    expect(
      liveAgentStatusOf({
        state: 'working',
        workingMode: 'monitoring',
        programStatus: { state: 'blocked', kind: 'question', observedAt: 1_000 }
      })
    ).toBe('permission')
    expect(
      liveAgentStatusOf({
        state: 'working',
        programStatus: { state: 'working', observedAt: 1_000 }
      })
    ).toBe('working')
  })

  it('preserves programStatus attention for fresh reader rows while ignoring stale or unconfirmed rows', () => {
    const scope = botOthersWorkScope({
      chatIds: [],
      paneKeys: ['hers'],
      dispatchIds: [],
      workspaces: [],
      automationIds: []
    })
    const now = AGENT_STATUS_STALE_AFTER_MS + 10_000
    const staleAt = now - AGENT_STATUS_STALE_AFTER_MS - 1
    expect(
      readersWorktreeStatus(
        [
          {
            paneKey: 'mine',
            state: 'working',
            updatedAt: now,
            programStatus: { state: 'blocked', kind: 'permission', observedAt: now }
          },
          { paneKey: 'hers', state: 'working', updatedAt: now }
        ],
        scope,
        'active',
        now
      )
    ).toBe('permission')
    expect(
      readersWorktreeStatus(
        [
          {
            paneKey: 'mine',
            state: 'working',
            updatedAt: staleAt,
            programStatus: { state: 'blocked', kind: 'permission', observedAt: staleAt }
          },
          { paneKey: 'hers', state: 'working', updatedAt: now }
        ],
        scope,
        'active',
        now
      )
    ).toBe('active')
    expect(
      readersWorktreeStatus(
        [
          {
            paneKey: 'mine',
            state: 'working',
            updatedAt: now,
            restoredUnconfirmed: true,
            programStatus: { state: 'blocked', kind: 'permission', observedAt: now }
          },
          { paneKey: 'hers', state: 'working', updatedAt: now }
        ],
        scope,
        'active',
        now
      )
    ).toBe('active')
  })
})
