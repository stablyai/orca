/** Drained in this order; `bulk` waits for everything else. */
export type WsOutboundQueuePriority = 'high' | 'normal' | 'bulk'

export type WsOutboundLaneEntry<TFrame> = {
  frame: TFrame | null
  bytes: number
  releaseQueuedBytes: () => void
  retained: boolean
  priority: WsOutboundQueuePriority
  partlySent?: boolean
}

type LaneState<TFrame> = {
  entries: (WsOutboundLaneEntry<TFrame> | undefined)[]
  head: number
  count: number
}

const LANE_COMPACTION_HEAD_THRESHOLD = 64

export type WsOutboundPriorityLanes<TFrame> = {
  highCount: () => number
  storageSlots: () => number
  push: (entry: WsOutboundLaneEntry<TFrame>) => void
  peekNext: () => WsOutboundLaneEntry<TFrame> | null
  popNext: () => void
  removeCanceled: (entry: WsOutboundLaneEntry<TFrame>) => void
  dropAll: () => void
  resetAll: () => void
}

export function createWsOutboundPriorityLanes<TFrame>(): WsOutboundPriorityLanes<TFrame> {
  const high: LaneState<TFrame> = { entries: [], head: 0, count: 0 }
  const normal: LaneState<TFrame> = { entries: [], head: 0, count: 0 }
  const bulk: LaneState<TFrame> = { entries: [], head: 0, count: 0 }
  const lanes = { high, normal, bulk }
  const drainOrder = [high, normal, bulk]
  const laneFor = (priority: WsOutboundQueuePriority): LaneState<TFrame> => lanes[priority]

  const advanceHead = (lane: LaneState<TFrame>): void => {
    while (lane.head < lane.entries.length && !lane.entries[lane.head]?.retained) {
      lane.head += 1
    }
  }

  const resetLane = (lane: LaneState<TFrame>): void => {
    lane.entries.length = 0
    lane.head = 0
    lane.count = 0
  }

  const compactLane = (lane: LaneState<TFrame>): void => {
    advanceHead(lane)
    if (lane.count === 0) {
      resetLane(lane)
    } else if (lane.head >= LANE_COMPACTION_HEAD_THRESHOLD) {
      lane.entries.splice(0, lane.head)
      lane.head = 0
    }
  }

  const activeLane = (): LaneState<TFrame> | null => {
    for (const lane of drainOrder) {
      if (lane.count > 0) {
        advanceHead(lane)
        if (lane.head < lane.entries.length) {
          return lane
        }
      }
    }
    return null
  }

  const dropLane = (lane: LaneState<TFrame>): void => {
    while (lane.head < lane.entries.length) {
      const entry = lane.entries[lane.head++]
      if (entry?.retained) {
        entry.retained = false
        entry.frame = null
        entry.releaseQueuedBytes()
      }
    }
    resetLane(lane)
  }

  return {
    highCount: () => high.count,
    storageSlots: () => high.entries.length + normal.entries.length + bulk.entries.length,
    push(entry): void {
      const lane = laneFor(entry.priority)
      lane.entries.push(entry)
      lane.count += 1
    },
    peekNext(): WsOutboundLaneEntry<TFrame> | null {
      const lane = activeLane()
      return lane?.entries[lane.head] ?? null
    },
    popNext(): void {
      const lane = activeLane()
      if (lane) {
        lane.entries[lane.head++] = undefined
        lane.count -= 1
        compactLane(lane)
      }
    },
    removeCanceled(entry): void {
      const lane = laneFor(entry.priority)
      lane.count -= 1
      const index = lane.entries.indexOf(entry, lane.head)
      if (index !== -1) {
        lane.entries[index] = undefined
      }
      compactLane(lane)
    },
    dropAll(): void {
      drainOrder.forEach(dropLane)
    },
    resetAll(): void {
      drainOrder.forEach(resetLane)
    }
  }
}
