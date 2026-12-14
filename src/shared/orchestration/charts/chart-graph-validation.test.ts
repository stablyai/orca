import { describe, expect, it } from 'vitest'
import {
  canConnectChartSeats,
  getPipelineStageOrder,
  validateChartAgainstWorkspaceKind,
  validateChartBlueprint
} from './chart-graph-validation'
import type { OrchestrationChartBlueprint } from './chart-schema'

function makeSeat(
  id: string,
  role: string,
  workspaceMode: 'current' | 'new-child' | 'new-top-level' | 'existing' = 'current'
) {
  return {
    id,
    role,
    agentId: 'claude' as const,
    brief: `Work as ${role}`,
    workspaceMode,
    position: { x: 0, y: 0 }
  }
}

function makeBlueprint(
  overrides: Partial<OrchestrationChartBlueprint>
): OrchestrationChartBlueprint {
  return {
    schemaVersion: 1,
    id: 'chart_1',
    slug: 'team-alpha',
    name: 'Team Alpha',
    shape: 'hierarchy',
    scope: 'profile',
    seats: [makeSeat('lead', 'Tech Lead'), makeSeat('dev', 'Developer')],
    edges: [{ id: 'e1', source: 'lead', target: 'dev', kind: 'manages' }],
    updatedAt: '2026-12-08T00:00:00.000Z',
    ...overrides
  }
}

describe('chart-graph-validation', () => {
  it('accepts a valid hierarchy tree with one director and reports valid connections', () => {
    const bp = makeBlueprint({
      seats: [
        makeSeat('lead', 'Lead'),
        makeSeat('fe', 'Frontend'),
        makeSeat('be', 'Backend'),
        makeSeat('qa', 'QA')
      ],
      edges: [
        { id: 'e1', source: 'lead', target: 'fe', kind: 'manages' },
        { id: 'e2', source: 'lead', target: 'be', kind: 'manages' }
      ]
    })

    const result = validateChartBlueprint(bp, { requireRunnable: true })
    expect(result.valid).toBe(true)
    expect(result.errors).toEqual([])
    expect(canConnectChartSeats(bp, 'fe', 'qa')).toEqual({ valid: true })
    expect(canConnectChartSeats(bp, 'fe', 'be').valid).toBe(false)
    expect(canConnectChartSeats(bp, 'fe', 'lead').valid).toBe(false)
    expect(canConnectChartSeats(bp, 'be', 'be').valid).toBe(false)
  })

  it('rejects hierarchy seats with multiple managers and cyclic graphs', () => {
    const multiManager = makeBlueprint({
      seats: [makeSeat('a', 'Lead A'), makeSeat('b', 'Lead B'), makeSeat('dev', 'Dev')],
      edges: [
        { id: 'e1', source: 'a', target: 'dev', kind: 'manages' },
        { id: 'e2', source: 'b', target: 'dev', kind: 'manages' }
      ]
    })
    const multiResult = validateChartBlueprint(multiManager)
    expect(multiResult.valid).toBe(false)
    expect(multiResult.errors.some((e) => e.code === 'multiple_managers')).toBe(true)

    const cyclic = makeBlueprint({
      seats: [makeSeat('a', 'A'), makeSeat('b', 'B')],
      edges: [
        { id: 'e1', source: 'a', target: 'b', kind: 'manages' },
        { id: 'e2', source: 'b', target: 'a', kind: 'manages' }
      ]
    })
    const cyclicResult = validateChartBlueprint(cyclic)
    expect(cyclicResult.valid).toBe(false)
    expect(cyclicResult.errors.some((e) => e.code === 'cycle_detected')).toBe(true)
    expect(cyclicResult.errors.some((e) => e.code === 'missing_director')).toBe(true)
  })

  it('orders pipeline stages topologically and validates gated edges', () => {
    const bp = makeBlueprint({
      shape: 'pipeline',
      seats: [makeSeat('review', 'Review'), makeSeat('plan', 'Plan'), makeSeat('code', 'Code')],
      edges: [
        { id: 'e1', source: 'plan', target: 'code', kind: 'handoff' },
        {
          id: 'e2',
          source: 'code',
          target: 'review',
          kind: 'handoff',
          gate: { enabled: true, maxRejectRounds: 2, criteria: 'Tests pass' }
        }
      ]
    })
    const result = validateChartBlueprint(bp, { requireRunnable: true })
    expect(result.valid).toBe(true)
    expect(getPipelineStageOrder(bp)).toEqual(['plan', 'code', 'review'])
    expect(canConnectChartSeats(bp, 'review', 'plan').valid).toBe(false)
  })

  it('rejects git-only workspace modes on non-git folder workspaces', () => {
    const bp = makeBlueprint({
      seats: [
        makeSeat('lead', 'Lead', 'current'),
        makeSeat('dev', 'Dev', 'new-child'),
        makeSeat('qa', 'QA', 'new-top-level')
      ],
      edges: [
        { id: 'e1', source: 'lead', target: 'dev', kind: 'manages' },
        { id: 'e2', source: 'lead', target: 'qa', kind: 'manages' }
      ]
    })
    expect(validateChartAgainstWorkspaceKind(bp, { isGitRepo: true })).toEqual([])
    const issues = validateChartAgainstWorkspaceKind(bp, { isGitRepo: false })
    expect(issues.map((i) => i.seatId)).toEqual(['dev', 'qa'])
    expect(issues.every((i) => i.code === 'folder_workspace_worktree_unsupported')).toBe(true)
  })

  it('rejects multiple enabled incoming quality gates targeting the same seat while keeping single-gate joins valid', () => {
    const doubleGated = makeBlueprint({
      shape: 'pipeline',
      seats: [makeSeat('a', 'A'), makeSeat('b', 'B'), makeSeat('c', 'C')],
      edges: [
        {
          id: 'e_ac',
          source: 'a',
          target: 'c',
          kind: 'handoff',
          gate: { enabled: true, maxRejectRounds: 2 }
        },
        {
          id: 'e_bc',
          source: 'b',
          target: 'c',
          kind: 'handoff',
          gate: { enabled: true, maxRejectRounds: 2 }
        }
      ]
    })
    const doubleResult = validateChartBlueprint(doubleGated, { requireRunnable: true })
    expect(doubleResult.valid).toBe(false)
    expect(doubleResult.errors.some((e) => e.code === 'multiple_incoming_gates')).toBe(true)

    const singleGatedJoin = makeBlueprint({
      shape: 'pipeline',
      seats: [makeSeat('a', 'A'), makeSeat('b', 'B'), makeSeat('c', 'C')],
      edges: [
        {
          id: 'e_ac',
          source: 'a',
          target: 'c',
          kind: 'handoff',
          gate: { enabled: true, maxRejectRounds: 2 }
        },
        {
          id: 'e_bc',
          source: 'b',
          target: 'c',
          kind: 'handoff',
          gate: { enabled: false, maxRejectRounds: 2 }
        }
      ]
    })
    expect(validateChartBlueprint(singleGatedJoin, { requireRunnable: true }).valid).toBe(true)
  })
})
