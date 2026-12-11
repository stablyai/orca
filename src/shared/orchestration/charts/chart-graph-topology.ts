import type { ChartEdge, ChartSeat } from './chart-schema'

export function findCycleEdges(seatIds: readonly string[], edges: readonly ChartEdge[]): string[] {
  const adj = new Map<string, ChartEdge[]>()
  for (const id of seatIds) {
    adj.set(id, [])
  }
  for (const edge of edges) {
    adj.get(edge.source)?.push(edge)
  }
  const color = new Map<string, 0 | 1 | 2>()
  const cycleEdgeIds: string[] = []
  const dfs = (nodeId: string): void => {
    color.set(nodeId, 1)
    for (const edge of adj.get(nodeId) ?? []) {
      const nextColor = color.get(edge.target) ?? 0
      if (nextColor === 1) {
        cycleEdgeIds.push(edge.id)
      } else if (nextColor === 0) {
        dfs(edge.target)
      }
    }
    color.set(nodeId, 2)
  }
  for (const id of seatIds) {
    if ((color.get(id) ?? 0) === 0) {
      dfs(id)
    }
  }
  return cycleEdgeIds
}

export function wouldCreateCycle(
  seats: readonly ChartSeat[],
  edges: readonly ChartEdge[],
  sourceId: string,
  targetId: string
): boolean {
  const adj = new Map<string, string[]>()
  for (const seat of seats) {
    adj.set(seat.id, [])
  }
  for (const edge of edges) {
    adj.get(edge.source)?.push(edge.target)
  }
  const queue = [targetId]
  const visited = new Set<string>([targetId])
  while (queue.length > 0) {
    const current = queue.shift()!
    if (current === sourceId) {
      return true
    }
    for (const next of adj.get(current) ?? []) {
      if (!visited.has(next)) {
        visited.add(next)
        queue.push(next)
      }
    }
  }
  return false
}

export function computeTopologicalSeatOrder(
  seats: readonly ChartSeat[],
  edges: readonly ChartEdge[]
): string[] {
  const orderIndex = new Map(seats.map((seat, idx) => [seat.id, idx]))
  const inDegree = new Map<string, number>()
  const adj = new Map<string, string[]>()
  for (const seat of seats) {
    inDegree.set(seat.id, 0)
    adj.set(seat.id, [])
  }
  for (const edge of edges) {
    if (!inDegree.has(edge.target) || !adj.has(edge.source)) {
      continue
    }
    inDegree.set(edge.target, (inDegree.get(edge.target) ?? 0) + 1)
    adj.get(edge.source)!.push(edge.target)
  }
  const ready = seats.filter((seat) => (inDegree.get(seat.id) ?? 0) === 0).map((seat) => seat.id)
  const sorted: string[] = []
  while (ready.length > 0) {
    ready.sort((a, b) => (orderIndex.get(a) ?? 0) - (orderIndex.get(b) ?? 0))
    const current = ready.shift()!
    sorted.push(current)
    for (const next of adj.get(current) ?? []) {
      const nextDegree = (inDegree.get(next) ?? 0) - 1
      inDegree.set(next, nextDegree)
      if (nextDegree === 0) {
        ready.push(next)
      }
    }
  }
  if (sorted.length !== seats.length) {
    throw new Error('Cannot compute pipeline stage order for a cyclic chart.')
  }
  return sorted
}
