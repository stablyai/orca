import {
  expectedEdgeKindForShape,
  type ChartEdge,
  type OrchestrationChartBlueprint
} from './chart-schema'
import {
  computeTopologicalSeatOrder,
  findCycleEdges,
  wouldCreateCycle
} from './chart-graph-topology'

export type ChartValidationIssue = {
  severity: 'error' | 'warning'
  code: string
  message: string
  seatId?: string
  edgeId?: string
}

export type ChartValidationResult = {
  valid: boolean
  errors: ChartValidationIssue[]
  warnings: ChartValidationIssue[]
}

function collectCommonStructureIssues(
  blueprint: OrchestrationChartBlueprint,
  options: { requireRunnable?: boolean } | undefined,
  issues: ChartValidationIssue[]
): { seatIds: Set<string>; validEdges: ChartEdge[] } {
  if (options?.requireRunnable && blueprint.seats.length === 0) {
    issues.push({
      severity: 'error',
      code: 'empty_chart',
      message: 'Add at least one seat before starting a team.'
    })
  }
  const seatIds = new Set<string>()
  for (const seat of blueprint.seats) {
    if (seatIds.has(seat.id)) {
      issues.push({
        severity: 'error',
        code: 'duplicate_seat_id',
        message: `Duplicate seat id "${seat.id}".`,
        seatId: seat.id
      })
    }
    seatIds.add(seat.id)
    if (seat.workspaceMode === 'existing' && !seat.existingWorkspaceId?.trim()) {
      issues.push({
        severity: 'error',
        code: 'missing_existing_workspace',
        message: `Seat "${seat.role}" uses an existing workspace without selecting one.`,
        seatId: seat.id
      })
    }
  }
  const edgeIds = new Set<string>()
  const pairKeys = new Set<string>()
  const validEdges: ChartEdge[] = []
  const expectedKind = expectedEdgeKindForShape(blueprint.shape)
  for (const edge of blueprint.edges) {
    if (edgeIds.has(edge.id)) {
      issues.push({
        severity: 'error',
        code: 'duplicate_edge_id',
        message: `Duplicate connection id "${edge.id}".`,
        edgeId: edge.id
      })
    }
    edgeIds.add(edge.id)
    if (!seatIds.has(edge.source) || !seatIds.has(edge.target)) {
      issues.push({
        severity: 'error',
        code: 'dangling_edge',
        message: `Connection "${edge.id}" references a missing seat.`,
        edgeId: edge.id
      })
      continue
    }
    if (edge.source === edge.target) {
      issues.push({
        severity: 'error',
        code: 'self_loop',
        message: 'A seat cannot connect to itself.',
        edgeId: edge.id,
        seatId: edge.source
      })
      continue
    }
    const pairKey = `${edge.source}\0${edge.target}`
    if (pairKeys.has(pairKey)) {
      issues.push({
        severity: 'error',
        code: 'duplicate_edge',
        message: 'Duplicate connection between the same two seats.',
        edgeId: edge.id
      })
      continue
    }
    pairKeys.add(pairKey)
    if (edge.kind !== expectedKind) {
      issues.push({
        severity: 'error',
        code: 'invalid_edge_kind',
        message: `Expected "${expectedKind}" connection for ${blueprint.shape} chart.`,
        edgeId: edge.id
      })
      continue
    }
    validEdges.push(edge)
  }
  return { seatIds, validEdges }
}

function validateShapeTopology(
  blueprint: OrchestrationChartBlueprint,
  seatIds: Set<string>,
  validEdges: readonly ChartEdge[],
  issues: ChartValidationIssue[]
): void {
  const inDegree = new Map<string, number>()
  const outDegree = new Map<string, number>()
  for (const id of seatIds) {
    inDegree.set(id, 0)
    outDegree.set(id, 0)
  }
  for (const edge of validEdges) {
    inDegree.set(edge.target, (inDegree.get(edge.target) ?? 0) + 1)
    outDegree.set(edge.source, (outDegree.get(edge.source) ?? 0) + 1)
  }
  for (const cycleEdgeId of findCycleEdges([...seatIds], validEdges)) {
    issues.push({
      severity: 'error',
      code: 'cycle_detected',
      message: 'Connections cannot form a cycle.',
      edgeId: cycleEdgeId
    })
  }
  switch (blueprint.shape) {
    case 'hierarchy': {
      for (const edge of validEdges) {
        if ((inDegree.get(edge.target) ?? 0) > 1) {
          issues.push({
            severity: 'error',
            code: 'multiple_managers',
            message: 'A subordinate seat in Hierarchy mode can report to only one manager.',
            seatId: edge.target,
            edgeId: edge.id
          })
        }
      }
      if (seatIds.size > 0 && ![...inDegree.values()].some((deg) => deg === 0)) {
        issues.push({
          severity: 'error',
          code: 'missing_director',
          message: 'Hierarchy chart must have at least one top-level director seat.'
        })
      }
      break
    }
    case 'pipeline': {
      const enabledGateTargets = new Map<string, string[]>()
      for (const edge of validEdges) {
        if (edge.gate && (edge.gate.maxRejectRounds < 1 || edge.gate.maxRejectRounds > 5)) {
          issues.push({
            severity: 'error',
            code: 'invalid_gate_rounds',
            message: 'Quality gate maxRejectRounds must be between 1 and 5.',
            edgeId: edge.id
          })
        }
        if (edge.gate?.enabled) {
          const list = enabledGateTargets.get(edge.target) ?? []
          list.push(edge.id)
          enabledGateTargets.set(edge.target, list)
        }
      }
      for (const [targetId, edgeIds] of enabledGateTargets) {
        if (edgeIds.length > 1) {
          for (const edgeId of edgeIds.slice(1)) {
            issues.push({
              severity: 'error',
              code: 'multiple_incoming_gates',
              message: 'A pipeline seat can have at most one enabled incoming quality gate.',
              seatId: targetId,
              edgeId
            })
          }
        }
      }
      break
    }
  }
  if (seatIds.size > 1 && validEdges.length > 0) {
    for (const seat of blueprint.seats) {
      if ((inDegree.get(seat.id) ?? 0) === 0 && (outDegree.get(seat.id) ?? 0) === 0) {
        issues.push({
          severity: 'warning',
          code: 'isolated_seat',
          message: `Seat "${seat.role}" is not connected to any other seat.`,
          seatId: seat.id
        })
      }
    }
  }
}

export function validateChartBlueprint(
  blueprint: OrchestrationChartBlueprint,
  options?: { requireRunnable?: boolean }
): ChartValidationResult {
  const issues: ChartValidationIssue[] = []
  const { seatIds, validEdges } = collectCommonStructureIssues(blueprint, options, issues)
  validateShapeTopology(blueprint, seatIds, validEdges, issues)
  const errors = issues.filter((issue) => issue.severity === 'error')
  const warnings = issues.filter((issue) => issue.severity === 'warning')
  return { valid: errors.length === 0, errors, warnings }
}

export function canConnectChartSeats(
  blueprint: Pick<OrchestrationChartBlueprint, 'shape' | 'seats' | 'edges'>,
  sourceId: string,
  targetId: string
): { valid: true } | { valid: false; reason: string } {
  if (sourceId === targetId) {
    return { valid: false, reason: 'A seat cannot connect to itself.' }
  }
  const hasSource = blueprint.seats.some((seat) => seat.id === sourceId)
  const hasTarget = blueprint.seats.some((seat) => seat.id === targetId)
  if (!hasSource || !hasTarget) {
    return { valid: false, reason: 'Connection endpoints must both exist on the canvas.' }
  }
  if (blueprint.edges.some((edge) => edge.source === sourceId && edge.target === targetId)) {
    return { valid: false, reason: 'These seats are already connected in that direction.' }
  }
  if (blueprint.shape === 'hierarchy' && blueprint.edges.some((edge) => edge.target === targetId)) {
    return { valid: false, reason: 'This seat already has a manager.' }
  }
  if (wouldCreateCycle(blueprint.seats, blueprint.edges, sourceId, targetId)) {
    return { valid: false, reason: 'This connection would create a cycle.' }
  }
  return { valid: true }
}

export function getPipelineStageOrder(blueprint: OrchestrationChartBlueprint): string[] {
  return computeTopologicalSeatOrder(blueprint.seats, blueprint.edges)
}

export function validateChartAgainstWorkspaceKind(
  blueprint: OrchestrationChartBlueprint,
  context: { isGitRepo: boolean }
): ChartValidationIssue[] {
  if (context.isGitRepo) {
    return []
  }
  return blueprint.seats
    .filter((seat) => seat.workspaceMode === 'new-child' || seat.workspaceMode === 'new-top-level')
    .map((seat) => ({
      severity: 'error' as const,
      code: 'folder_workspace_worktree_unsupported',
      message: `Seat "${seat.role}" uses "${seat.workspaceMode}", which requires a Git repository. Switch workspace mode to "current".`,
      seatId: seat.id
    }))
}
