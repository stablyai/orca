import { runEachDespiteErrors } from '../../../errors/run-each-despite-errors'
import { REMOTE_RUNTIME_MAX_WEBSOCKET_FRAME_BYTES } from '../../remote-runtime-memory-limits'
import {
  decodeLaneFrame,
  encodeLaneClose,
  encodeLaneMessage,
  encodeLaneOpen,
  isLaneKind,
  LaneMessageAssembler,
  LaneOpcode,
  readLaneClose
} from '../../protocol/relay-link-lanes'
import type { RelayClientSocket } from './relay-client-platform'

type LaneEvents = {
  onMessage: (message: string | Uint8Array) => void
  onClose: (code: number, reason: string) => void
}

type OpenLane = { events: LaneEvents; assembler: LaneMessageAssembler }

/** The client half of link lanes (`relay-link-lanes.ts`): the sockets one Relay link stands in for. */
export class RelayLinkLanesClient {
  private readonly lanes = new Map<number, OpenLane>()
  // Never reused on this link, so a late frame can't reach a newer lane.
  private lastLane = 0

  constructor(
    private readonly send: (frame: Uint8Array) => boolean,
    private readonly backlogBytes: () => number
  ) {}

  open(events: LaneEvents): RelayClientSocket {
    const lane = ++this.lastLane
    this.lanes.set(lane, {
      events,
      assembler: new LaneMessageAssembler()
    })
    this.send(encodeLaneOpen(lane))
    const isOpen = (): boolean => this.lanes.has(lane)
    const { backlogBytes } = this
    return {
      OPEN: 1,
      get readyState() {
        return isOpen() ? 1 : 3
      },
      // The link's: a busy share waits in its own queue, not in the one it shares with the others.
      get bufferedAmount() {
        return backlogBytes()
      },
      send: (message) => {
        if (isOpen() && !encodeLaneMessage(lane, message).every((frame) => this.send(frame))) {
          throw new Error('relay link closed')
        }
      },
      close: () => {
        if (this.lanes.delete(lane)) {
          this.send(encodeLaneClose(lane, 1000, ''))
        }
      }
    }
  }

  /** False for bytes that aren't a lane frame; a frame for a closed lane is dropped. */
  deliver(bytes: Uint8Array<ArrayBufferLike>): boolean {
    if (!isLaneKind(bytes)) {
      return false
    }
    const frame = decodeLaneFrame(bytes)
    const open = frame && this.lanes.get(frame.lane)
    if (!frame || !open || frame.opcode === LaneOpcode.Open) {
      return true
    }
    if (frame.opcode === LaneOpcode.Close) {
      const { code, reason } = readLaneClose(frame.payload)
      this.end(frame.lane, code, reason)
      return true
    }
    const read = open.assembler.add(frame, REMOTE_RUNTIME_MAX_WEBSOCKET_FRAME_BYTES)
    if (read.kind === 'message') {
      open.events.onMessage(read.message)
    } else if (read.kind === 'invalid') {
      this.send(encodeLaneClose(frame.lane, 1009, ''))
      this.end(frame.lane, 1009, '')
    }
    return true
  }

  /** The link closed: so did every socket on it. */
  closeAll(code: number, reason: string): void {
    runEachDespiteErrors(this.lanes.keys(), (lane) => this.end(lane, code, reason))
  }

  private end(lane: number, code: number, reason: string): void {
    const open = this.lanes.get(lane)
    if (this.lanes.delete(lane)) {
      open?.events.onClose(code, reason)
    }
  }
}
