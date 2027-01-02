/** Drained in this order, except that a paced queue gives waiting `bulk` a small share. */
export type WsOutboundQueuePriority = 'high' | 'normal' | 'bulk'

export type WsOutboundLaneEntry<TFrame> = {
  frame: TFrame | null
  bytes: number
  releaseQueuedBytes: () => void
  retained: boolean
  priority: WsOutboundQueuePriority
  /** Whose frame it is, where several share a queue. */
  sender?: object
  turn?: number
  partlySent?: boolean
}

type LaneState<TFrame> = {
  entries: (WsOutboundLaneEntry<TFrame> | undefined)[]
  head: number
  count: number
  /** The turn last taken. */
  turn: number
}

const LANE_COMPACTION_HEAD_THRESHOLD = 64

type WsOutboundPriorityLanes<TFrame> = {
  highCount: () => number
  bulkCount: () => number
  storageSlots: () => number
  push: (entry: WsOutboundLaneEntry<TFrame>) => void
  peekNext: (bulkTurn: boolean) => WsOutboundLaneEntry<TFrame> | null
  /** Removes the head entry that peekNext returned. */
  pop: (entry: WsOutboundLaneEntry<TFrame>) => void
  removeCanceled: (entry: WsOutboundLaneEntry<TFrame>) => void
  dropAll: () => void
  resetAll: () => void
}

export function createWsOutboundPriorityLanes<TFrame>(): WsOutboundPriorityLanes<TFrame> {
  const high: LaneState<TFrame> = { entries: [], head: 0, count: 0, turn: 0 }
  const normal: LaneState<TFrame> = { entries: [], head: 0, count: 0, turn: 0 }
  const bulk: LaneState<TFrame> = { entries: [], head: 0, count: 0, turn: 0 }
  const lanes = { high, normal, bulk }
  const drainOrder = [high, normal, bulk]
  const bulkTurnOrder = [high, bulk, normal]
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
    lane.turn = 0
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

  const activeLane = (bulkTurn: boolean): LaneState<TFrame> | null => {
    for (const lane of bulkTurn ? bulkTurnOrder : drainOrder) {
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

  /**
   * Senders share a lane by bytes: a frame goes behind its sender's own, and among the others' as if
   * each sent alone. With one sender that is plain FIFO. Never ahead of the next to go: part of it may be out.
   */
  const insert = (lane: LaneState<TFrame>, entry: WsOutboundLaneEntry<TFrame>): void => {
    const { entries, head } = lane
    const own = entries.findLast((other) => other && other.sender === entry.sender)
    entry.turn = Math.max(lane.turn, own ? own.turn! + own.bytes : 0)
    let at = entries.length
    while (at > head + 1 && (entries[at - 1]?.turn ?? entry.turn) > entry.turn) {
      at -= 1
    }
    entries.splice(at, 0, entry)
  }

  return {
    highCount: () => high.count,
    bulkCount: () => bulk.count,
    storageSlots: () => high.entries.length + normal.entries.length + bulk.entries.length,
    push(entry): void {
      const lane = laneFor(entry.priority)
      insert(lane, entry)
      lane.count += 1
    },
    peekNext(bulkTurn): WsOutboundLaneEntry<TFrame> | null {
      const lane = activeLane(bulkTurn)
      return lane?.entries[lane.head] ?? null
    },
    pop(entry): void {
      const lane = laneFor(entry.priority)
      lane.turn = entry.turn!
      lane.entries[lane.head++] = undefined
      lane.count -= 1
      compactLane(lane)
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
