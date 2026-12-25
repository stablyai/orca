import {
  LIVE_SEGMENT_PAUSE_MS,
  LIVE_TURN_END_PAUSE_MS,
  LIVE_UNFINISHED_TURN_END_PAUSE_MS,
  type LiveClock,
  type LiveLaneInput,
  type LiveSegment,
  type LiveTurn
} from './live-session-protocol'
import { liveTurnLooksUnfinished, liveVoiceCommand } from './live-voice-commands'

/** Where a closed mic session's last words go, apart from the phrase the next session is hearing. */
export type LiveLatePhrase = {
  /** Text the closed session still posts for what it heard. */
  final(heard: string): void
  /** The session is over. Returns the words last shown that no final text covered. */
  settle(): string
}

export type LiveTurnTakingOptions = {
  turnEndPauseMs?: number
  unfinishedTurnEndPauseMs?: number
}

/**
 * Turns one open mic's speech events into segments and turns. Segments close at the speech host's pause;
 * a turn ends when the silence after its last segment outlasts the turn pause, or when asked to.
 */
export class LiveTurnTaking {
  private open: LiveSegment | null = null
  private closed: LiveSegment[] = []
  private hearing = false
  private nextSegment = 0
  private nextTurn = 0
  private cancelTurnEnd: (() => void) | null = null
  /** The phrase still being spoken, as last heard and as far as an explicit send already took it. */
  private heard = ''
  private sent: string[] = []
  /** Closed mic sessions whose last words may still come; they hold the turn open. */
  private late = 0

  constructor(
    private readonly clock: LiveClock,
    private readonly emit: (input: LiveLaneInput) => void,
    private readonly options: LiveTurnTakingOptions = {}
  ) {}

  /** The unsent turn: its closed segments, then the one being spoken. */
  get segments(): readonly LiveSegment[] {
    return this.open ? [...this.closed, this.open] : this.closed
  }

  get isHearing(): boolean {
    return this.hearing
  }

  /** The text so far of the segment being spoken. */
  partial(heard: string): void {
    const text = this.unsent(heard)
    if (!text.trim()) {
      // The recognizer took back the words it had added after the sent ones.
      if (this.open) {
        this.emit({ type: 'segment', segment: { ...this.open, rev: this.open.rev + 1, text: '' } })
        this.open = null
        this.heard = heard
        this.arm()
      }
      return
    }
    this.heard = heard
    this.disarm()
    const now = this.clock.now()
    this.open = this.open
      ? { ...this.open, rev: this.open.rev + 1, text, t1: now }
      : { id: `s${this.nextSegment++}`, rev: 0, text, final: false, t0: now, t1: now }
    this.emit({ type: 'segment', segment: this.open })
  }

  /** The pause closed the segment; empty text means the sound held no words. */
  final(heard: string): void {
    const open = this.open
    const sent = this.sent
    this.open = null
    this.sent = []
    this.close(heard, sent, open)
  }

  private close(heard: string, sent: string[], open: LiveSegment | null): void {
    const text = withoutSent(heard, sent)
    const now = this.clock.now()
    if (!text.trim()) {
      if (open) {
        this.emit({
          type: 'segment',
          segment: { ...open, rev: open.rev + 1, text: '', final: true }
        })
      }
      this.arm()
      return
    }
    const segment: LiveSegment = open
      ? { ...open, rev: open.rev + 1, text, final: true, t1: now }
      : { id: `s${this.nextSegment++}`, rev: 0, text, final: true, t0: now, t1: now }
    // Why the whole phrase: "stop" left over from "tell me when to stop" is the end of a sentence, not a command.
    const command = liveVoiceCommand(heard)
    if (command) {
      // The command's own words are never sent on.
      this.emit({ type: 'segment', segment: { ...segment, text: '' } })
      if (command === 'discard') {
        this.discardTurn()
      }
      this.emit({ type: 'command', command })
      this.arm()
      return
    }
    this.closed.push(segment)
    this.emit({ type: 'segment', segment })
    this.arm()
  }

  /** The voice detector hears speech whose text is not final yet, or stopped hearing it. */
  speech(pending: boolean): void {
    if (pending === this.hearing) {
      return
    }
    this.hearing = pending
    if (pending) {
      this.disarm()
      this.emit({ type: 'speech_started' })
    } else {
      this.arm()
    }
  }

  /** Ends the turn now, with the words heard so far. */
  endTurn(reason: LiveTurn['reason'] = 'explicit'): void {
    this.disarm()
    const segments = reason === 'explicit' ? [...this.segments] : this.closed
    if (reason === 'explicit') {
      // Why: the speech host still posts the whole phrase when it ends, and those words must not be sent twice.
      this.sent = this.open ? wordsOf(this.heard) : this.sent
      this.open = null
    }
    this.closed = []
    const text = segments
      .map((segment) => segment.text.trim())
      .filter(Boolean)
      .join(' ')
    if (text) {
      this.emit({
        type: 'turn_end',
        turn: { id: `t${this.nextTurn++}`, text, segments, reason }
      })
    }
  }

  /** Drops the unsent words. */
  discardTurn(): void {
    this.disarm()
    for (const segment of this.segments) {
      this.emit({ type: 'segment', segment: { ...segment, rev: segment.rev + 1, text: '' } })
    }
    this.open = null
    this.closed = []
  }

  /**
   * The mic's session closed, and another may open at once. The closed one's phrase leaves with it:
   * its last words arrive through the returned sink, so they cannot replace or cut the next session's phrase.
   */
  handOff(): LiveLatePhrase {
    let sent = this.sent
    let shown = this.open?.text ?? ''
    this.sent = []
    this.heard = ''
    this.hearing = false
    if (this.open) {
      const open = this.open
      this.open = null
      this.emit({ type: 'segment', segment: { ...open, rev: open.rev + 1, text: '', final: true } })
    }
    this.late += 1
    let settled = false
    return {
      final: (heard) => {
        if (!settled) {
          shown = ''
          this.close(heard, sent, null)
          sent = []
        }
      },
      settle: () => {
        if (settled) {
          return ''
        }
        settled = true
        this.late -= 1
        this.arm()
        return shown
      }
    }
  }

  private unsent(text: string): string {
    return withoutSent(text, this.sent)
  }

  private disarm(): void {
    this.cancelTurnEnd?.()
    this.cancelTurnEnd = null
  }

  // Counted from the segment's close, which the speech host reports one segment pause after the last word.
  private arm(): void {
    this.disarm()
    if (this.closed.length === 0 || this.hearing || this.open || this.late > 0) {
      return
    }
    const text = this.closed.map((segment) => segment.text).join(' ')
    const pause = liveTurnLooksUnfinished(text)
      ? (this.options.unfinishedTurnEndPauseMs ?? LIVE_UNFINISHED_TURN_END_PAUSE_MS)
      : (this.options.turnEndPauseMs ?? LIVE_TURN_END_PAUSE_MS)
    this.cancelTurnEnd = this.clock.setTimer(
      () => {
        this.cancelTurnEnd = null
        this.endTurn('pause')
      },
      Math.max(0, pause - LIVE_SEGMENT_PAUSE_MS)
    )
  }
}

// Only a phrase that still begins with the sent words loses them: a phrase heard differently since is sent whole.
function withoutSent(text: string, sent: string[]): string {
  const words = text.trim().split(/\s+/)
  const begins = wordsOf(text).slice(0, sent.length).join(' ') === sent.join(' ')
  return sent.length > 0 && begins ? words.slice(sent.length).join(' ') : text
}

// Compared without case or punctuation, which the recognizer changes as a phrase grows.
function wordsOf(text: string): string[] {
  const plain = text.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, '')
  return plain.trim().split(/\s+/).filter(Boolean)
}
