import type { ComputerBatchPoint, ComputerBatchRect } from './computer-batch-types'

export const COMPUTER_OVERLAY_STATE_CHANNEL = 'computerOverlay:state'
export const COMPUTER_OVERLAY_ACTION_CHANNEL = 'computerOverlay:action'

export type ComputerOverlayPhase = 'idle' | 'running' | 'asking' | 'stopped' | 'done' | 'failed'

/** What the overlay draws. Positions are relative to the overlay window, which covers one display. */
export type ComputerOverlayState = {
  phase: ComputerOverlayPhase
  /** The app being controlled, as the agent named it. */
  app?: string
  /** The agent's own one-line description of what it is doing. */
  say?: string
  step?: { index: number; count: number; method: string }
  cursor?: ComputerBatchPoint
  highlight?: ComputerBatchRect
  /** Grows with every new target, so the same position can be highlighted twice. */
  targetSeq: number
  /** `id` goes back with the answer, so it can only answer the question that was on screen. */
  approval?: { id: number; name: string }
  /** False where no stop key is registered, so the overlay does not promise one. */
  stopKey: boolean
  /** The app's UI language, so the overlay page can load the same catalog. */
  language?: string
}

export type ComputerOverlayAction =
  | { type: 'stop' }
  | { type: 'approval'; id: number; allow: boolean }
  /** The pointer is over a control, so the window must take clicks instead of passing them through. */
  | { type: 'interactive'; value: boolean }
  /** The page is listening and wants the current state. */
  | { type: 'ready' }

export type ComputerOverlayApi = {
  onState(listener: (state: ComputerOverlayState) => void): () => void
  send(action: ComputerOverlayAction): void
}

export const IDLE_COMPUTER_OVERLAY_STATE: ComputerOverlayState = {
  phase: 'idle',
  targetSeq: 0,
  stopKey: false
}
