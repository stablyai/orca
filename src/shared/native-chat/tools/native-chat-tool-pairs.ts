import type {
  NativeChatBlock,
  NativeChatToolCallBlock,
  NativeChatToolResultBlock
} from '../native-chat-types'

export type NativeChatToolPair = {
  call?: NativeChatToolCallBlock
  result?: NativeChatToolResultBlock
}

type PendingCall = {
  slot: number
  block: NativeChatToolCallBlock
  callId: string | undefined
  previous?: PendingCall
  next?: PendingCall
  nextWithId?: PendingCall
}

type CallIdQueue = { first: PendingCall; last: PendingCall }

export class PendingToolCalls {
  first: PendingCall | undefined
  private last: PendingCall | undefined
  private byId: Map<string, CallIdQueue> | undefined

  get empty(): boolean {
    return this.first === undefined
  }

  add(slot: number, block: NativeChatToolCallBlock): void {
    const call: PendingCall = { slot, block, callId: block.callId, previous: this.last }
    if (this.last) {
      this.last.next = call
    } else {
      this.first = call
    }
    this.last = call
    if (this.byId) {
      this.indexCall(call, this.byId)
    }
  }

  private indexCall(call: PendingCall, byId: Map<string, CallIdQueue>): void {
    if (call.callId === undefined) {
      return
    }
    const queue = byId.get(call.callId)
    if (queue) {
      queue.last.nextWithId = call
      queue.last = call
    } else {
      byId.set(call.callId, { first: call, last: call })
    }
  }

  take(callId: string | undefined): number | undefined {
    let call = this.first
    if (call && callId !== undefined && call.callId !== callId) {
      if (!this.byId) {
        const byId = new Map<string, CallIdQueue>()
        // Ordered results need only the FIFO; build the index when a named result misses its head.
        for (let pending: PendingCall | undefined = call; pending; pending = pending.next) {
          this.indexCall(pending, byId)
        }
        this.byId = byId
      }
      call = this.byId.get(callId)?.first
    }
    if (!call) {
      return undefined
    }
    if (call.previous) {
      call.previous.next = call.next
    } else {
      this.first = call.next
    }
    if (call.next) {
      call.next.previous = call.previous
    } else {
      this.last = call.previous
    }
    // The global oldest call is also the oldest of its ID, so both answers pop an ID head.
    if (this.byId && call.callId !== undefined) {
      const queue = this.byId.get(call.callId)
      if (queue && call.nextWithId) {
        queue.first = call.nextWithId
      } else {
        this.byId.delete(call.callId)
      }
    }
    if (!this.first) {
      this.byId = undefined
    }
    return call.slot
  }
}

/** Named results answer the oldest call with that ID; unnamed results answer the oldest call. */
export function pairToolBlocks(
  blocks: readonly NativeChatBlock[],
  limit = Infinity
): NativeChatToolPair[] {
  const pairs: NativeChatToolPair[] = []
  pairToolBlocksReportingUnpaired(blocks, limit, pairs)
  return pairs
}

export function unpairedToolResultIndices(blocks: readonly NativeChatBlock[]): ReadonlySet<number> {
  const unpaired = new Set<number>()
  pendingCalls.set(
    blocks,
    pairToolBlocksReportingUnpaired(blocks, Infinity, undefined, (index) => unpaired.add(index))
  )
  return unpaired
}

// What folding's pairing of a row left without a result.
const pendingCalls = new WeakMap<readonly NativeChatBlock[], PendingToolCalls>()

/** `to` is `from` without its unpaired results, so the same calls are open. */
export function keepPending(from: readonly NativeChatBlock[], to: readonly NativeChatBlock[]) {
  pendingCalls.set(to, pendingCalls.get(from)!)
}

/** The calls of a row with neither a state of their own nor a result there. */
export function openStatelessCalls(blocks: readonly NativeChatBlock[]): NativeChatToolCallBlock[] {
  const open: NativeChatToolCallBlock[] = []
  const pending = pendingCalls.get(blocks) ?? pairToolBlocksReportingUnpaired(blocks, Infinity)
  for (let call = pending.first; call; call = call.next) {
    if (call.block.state === undefined) {
      open.push(call.block)
    }
  }
  return open
}

function pairToolBlocksReportingUnpaired(
  blocks: readonly NativeChatBlock[],
  limit: number,
  pairs?: NativeChatToolPair[],
  onUnpaired?: (index: number) => void
): PendingToolCalls {
  let pairCount = 0
  const pending = new PendingToolCalls()
  for (let index = 0; index < blocks.length; index += 1) {
    if (pairCount >= limit && pending.empty) {
      break
    }
    const block = blocks[index]
    if (block.type === 'tool-call') {
      if (pairCount < limit) {
        pending.add(pairCount, block)
        pairs?.push({ call: block })
        pairCount += 1
      }
      continue
    }
    if (block.type !== 'tool-result') {
      continue
    }
    const slot = pending.take(block.callId)
    if (slot === undefined) {
      onUnpaired?.(index)
      if (pairCount < limit) {
        pairs?.push({ result: block })
        pairCount += 1
      }
    } else if (pairs) {
      pairs[slot]!.result = block
    }
  }
  return pending
}
