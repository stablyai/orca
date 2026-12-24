/** A pause this long closes a segment. The speech host cuts on it; the session counts a turn's end from it. */
export const LIVE_SEGMENT_PAUSE_MS = 350
/** Silence after the last word that ends the speaker's turn. */
export const LIVE_TURN_END_PAUSE_MS = 900
/** The same, when the words so far read as half a sentence. */
export const LIVE_UNFINISHED_TURN_END_PAUSE_MS = 2000

/** One stretch of speech between pauses. Its text is replaced by id as `rev` rises, never appended. */
export type LiveSegment = {
  id: string
  rev: number
  text: string
  /** False while it is still being spoken: its text may change. */
  final: boolean
  /** Session clock, ms: first heard and last changed. */
  t0: number
  t1: number
}

export type LiveTurn = {
  id: string
  text: string
  segments: readonly LiveSegment[]
  reason: 'pause' | 'explicit'
}

/** Said alone as a whole segment: `stop` interrupts the agent, `discard` drops the words not yet sent. */
export type LiveVoiceCommand = 'stop' | 'discard'

/**
 * What a session tells the lane that answers it. The agent-only lane sends each turn to the chat's agent;
 * a fast listener model is another lane over the same input, and may answer from `segment` before `turn_end`.
 */
export type LiveLaneInput =
  | { type: 'segment'; segment: LiveSegment }
  /** The speaker started talking, which cancels whatever a lane was saying. */
  | { type: 'speech_started' }
  | { type: 'turn_end'; turn: LiveTurn }
  | { type: 'command'; command: LiveVoiceCommand }
  | { type: 'agent_event'; kind: 'started' | 'done' }

export type LiveLane = {
  accept(input: LiveLaneInput): void
  close(): unknown
}

/** Injected so turn timing runs on a test's clock. */
export type LiveClock = {
  now(): number
  /** Returns its cancel. */
  setTimer(run: () => void, ms: number): () => void
}
