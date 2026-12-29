import type { LiveClock, LiveLane, LiveLaneInput, LiveTurn } from './live-session-protocol'

/** The chat's own agent, whichever it is, through the chat's own send and Stop. */
export type LiveAgentBridge = {
  /** True once sent, 'queued' when the chat holds it behind the running turn, false when it can't take it now. */
  send(text: string): boolean | 'queued' | Promise<boolean | 'queued'>
  isWorking(): boolean
  interrupt(): void
}

export type LiveLaneNotice = 'agent-stopped' | 'nothing-to-stop' | 'discarded'

export type LiveAgentOnlyLaneEvents = {
  /** Turns waiting for the chat to take them, oldest first. */
  onOutbox(turns: readonly LiveTurn[]): void
  onNotice(notice: LiveLaneNotice): void
}

const RETRY_SEND_MS = 1000

/**
 * Live without a listener model: every finished turn goes to the chat's agent as a message, in order.
 * The chat queues or steers what arrives mid-turn, as it does for typed follow-ups.
 */
export class LiveAgentOnlyLane implements LiveLane {
  private outbox: LiveTurn[] = []
  private sending = false
  private closed = false
  private cancelRetry: (() => void) | null = null
  /** The turn the chat is deciding on. Only its answer says whether the chat has it. */
  private inFlight: { turn: LiveTurn; taken: Promise<boolean> } | null = null

  constructor(
    private readonly bridge: () => LiveAgentBridge | null,
    private readonly clock: LiveClock,
    private readonly events: LiveAgentOnlyLaneEvents
  ) {}

  accept(input: LiveLaneInput): void {
    if (this.closed) {
      return
    }
    if (input.type === 'turn_end') {
      this.outbox.push(input.turn)
      this.events.onOutbox(this.outbox)
      void this.flush()
    } else if (input.type === 'command') {
      this.runCommand(input.command)
    } else if (input.type === 'agent_event') {
      void this.flush()
    }
  }

  /**
   * Ends the lane and hands back what the chat does not have: `unsent` never went out, and `refused`
   * resolves with the turn that was on its way only if the chat turns it down. Why apart: a turn the
   * chat accepts after the close must not also come back as text to send again.
   */
  close(): { unsent: readonly LiveTurn[]; refused: Promise<LiveTurn | null> } {
    this.closed = true
    this.cancelRetry?.()
    this.cancelRetry = null
    const inFlight = this.inFlight
    const unsent = inFlight ? this.outbox.slice(1) : this.outbox
    this.outbox = []
    return {
      unsent,
      refused: inFlight
        ? inFlight.taken.then((taken) => (taken ? null : inFlight.turn))
        : Promise.resolve(null)
    }
  }

  private runCommand(command: 'stop' | 'discard'): void {
    if (command === 'discard') {
      this.events.onNotice('discarded')
      return
    }
    const bridge = this.bridge()
    if (bridge?.isWorking()) {
      bridge.interrupt()
      this.events.onNotice('agent-stopped')
    } else {
      this.events.onNotice('nothing-to-stop')
    }
  }

  private async flush(): Promise<void> {
    if (this.sending || this.closed) {
      return
    }
    this.cancelRetry?.()
    this.cancelRetry = null
    this.sending = true
    try {
      while (this.outbox.length > 0 && !this.closed) {
        const turn = this.outbox[0]
        this.inFlight = { turn, taken: this.trySend(turn) }
        const taken = await this.inFlight.taken
        this.inFlight = null
        if (this.closed) {
          return
        }
        if (!taken) {
          this.cancelRetry = this.clock.setTimer(() => void this.flush(), RETRY_SEND_MS)
          return
        }
        this.outbox = this.outbox.slice(1)
        this.events.onOutbox(this.outbox)
      }
    } finally {
      this.sending = false
    }
  }

  private async trySend(turn: LiveTurn): Promise<boolean> {
    const bridge = this.bridge()
    if (!bridge) {
      return false
    }
    try {
      return (await bridge.send(turn.text)) !== false
    } catch {
      return false
    }
  }
}
