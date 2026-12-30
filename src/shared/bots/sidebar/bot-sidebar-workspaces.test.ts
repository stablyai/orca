import { describe, expect, it } from 'vitest'
import {
  botActivityWorkerKey,
  botActivityWorkerStatuses,
  botActivityWorkerEnvironmentId,
  botActivityWorkerWorkspaceId,
  botRowWorkerWorkspaceIds,
  botWorkerOwnEntryEligible,
  dropLiveHomeWorkerStatus,
  filterBotActivityWorkersByDownHosts,
  mergeBotWorkerStatuses
} from './bot-sidebar-workspaces'

const NOW = 2_000_000_000_000
import type { WorktreeStatus } from '../../worktree/row-display/worktree-status-rollup'
type EligibilityEntry = Parameters<typeof botWorkerOwnEntryEligible>[0]
const ownEntry = (overrides: Partial<EligibilityEntry> = {}): EligibilityEntry => ({
  paneKey: 'pane-1',
  state: 'working',
  updatedAt: NOW,
  ...overrides
})

describe('botRowWorkerWorkspaceIds', () => {
  it('counts an active dispatched worker whose worktree has no lineage or owner association', () => {
    expect(botRowWorkerWorkspaceIds(['home-worker'], ['separate-git-worktree'])).toEqual([
      'home-worker',
      'separate-git-worktree'
    ])
  })

  it('keeps one id when the worker is both associated and listed by Activity', () => {
    expect(botRowWorkerWorkspaceIds(['worker-1'], ['worker-1'])).toEqual(['worker-1'])
  })
})

describe('botActivityWorkerStatuses', () => {
  it('retains a chat worker that has a worktree but no agent-status row', () => {
    expect(
      botActivityWorkerStatuses([{ workspaceId: 'chat-worktree', dot: 'working' }])
    ).toEqual(new Map([['chat-worktree', 'working']]))
  })

  it('marks an Activity worker waiting on its owner as permission', () => {
    expect(
      botActivityWorkerStatuses([
        { workspaceId: 'shared', dot: 'working' },
        { workspaceId: 'shared', dot: 'waiting' },
        { workspaceId: null, dot: 'working' }
      ])
    ).toEqual(new Map([['shared', 'permission']]))
  })
})

describe('mergeBotWorkerStatuses', () => {
  it('fills in an inactive workspace from its Activity worker', () => {
    expect(
      mergeBotWorkerStatuses(
        new Map([['chat-worktree', 'inactive']]),
        new Map([['chat-worktree', 'working']])
      )
    ).toEqual(new Map([['chat-worktree', 'working']]))
  })

  it('keeps live workspace evidence and drops an Activity workspace whose host is down', () => {
    expect(
      mergeBotWorkerStatuses(
        new Map([
          ['working-workspace', 'working'],
          ['waiting-workspace', 'permission']
        ]),
        new Map([
          ['working-workspace', 'permission'],
          ['waiting-workspace', 'working'],
          ['down-workspace', 'working']
        ])
      )
    ).toEqual(
      new Map([
        ['working-workspace', 'working'],
        ['waiting-workspace', 'permission']
      ])
    )
  })
})

describe('botWorkerOwnEntryEligible', () => {
  it('keeps a fresh own row', () => {
    expect(botWorkerOwnEntryEligible(ownEntry(), NOW)).toBe(true)
  })

  it('drops stale, restored-unconfirmed, and sleeping own rows', () => {
    expect(botWorkerOwnEntryEligible(ownEntry({ updatedAt: NOW - 31 * 60 * 1000 }), NOW)).toBe(false)
    expect(botWorkerOwnEntryEligible(ownEntry({ restoredUnconfirmed: true }), NOW)).toBe(false)
    expect(
      botWorkerOwnEntryEligible(ownEntry({ paneSleep: { ptyId: 'pty-1' } }), NOW)
    ).toBe(false)
  })

  it('keeps a host-owned row past the local freshness window', () => {
    expect(
      botWorkerOwnEntryEligible(
        ownEntry({ structuredHostOwned: true, updatedAt: NOW - 31 * 60 * 1000 }),
        NOW
      )
    ).toBe(true)
  })
})

describe('botActivityWorkerKey', () => {
  it('keeps local and paired workers with the same raw worktree id separate', () => {
    const pairedKey = 'runtime:paired\0same-worktree'
    expect(
      botActivityWorkerStatuses([
        { workspaceId: 'same-worktree', dot: 'working' },
        { workspaceId: 'same-worktree', hostId: 'runtime:paired', dot: 'waiting' }
      ])
    ).toEqual(
      new Map([
        ['same-worktree', 'working'],
        [pairedKey, 'permission']
      ])
    )
    expect(botActivityWorkerKey('same-worktree', 'runtime:paired')).toBe(pairedKey)
    expect(botActivityWorkerWorkspaceId(pairedKey)).toBe('same-worktree')
  })
})

describe('dropLiveHomeWorkerStatus', () => {
  it('does not count a Home worker again when its live agent row is already counted', () => {
    const workspaceStatuses = new Map<string, WorktreeStatus>([
      ['home', 'working'],
      ['other', 'inactive']
    ])
    const statuses = new Map<string, WorktreeStatus>([
      ['home', 'working'],
      ['other', 'inactive'],
      ['runtime:paired\0home', 'permission']
    ])
    const result = dropLiveHomeWorkerStatus(statuses, workspaceStatuses, 'home')
    expect(result.has('home')).toBe(false)
    expect(result.get('other')).toBe('inactive')
    expect(result.get('runtime:paired\0home')).toBe('permission')
  })

  it('keeps a Home worker when only Activity has a live row for it', () => {
    const result = dropLiveHomeWorkerStatus(
      new Map([['home', 'working']]),
      new Map([['home', 'inactive']]),
      'home'
    )
    expect(result.get('home')).toBe('working')
  })
})

describe('filterBotActivityWorkersByDownHosts', () => {
  it('drops a paired worker on a disconnected host while keeping local and reachable paired workers', () => {
    const statuses = new Map<string, WorktreeStatus>([
      ['same-worktree', 'working'],
      ['runtime:paired\0same-worktree', 'permission'],
      ['runtime:other\0same-worktree', 'working']
    ])
    expect(botActivityWorkerEnvironmentId('runtime:paired\0same-worktree')).toBe('paired')
    expect(filterBotActivityWorkersByDownHosts(statuses, new Set(['paired']))).toEqual(
      new Map<string, WorktreeStatus>([
        ['same-worktree', 'working'],
        ['runtime:other\0same-worktree', 'working']
      ])
    )
  })
})
