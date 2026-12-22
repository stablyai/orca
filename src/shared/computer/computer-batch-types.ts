export const COMPUTER_BATCH_MAX_STEPS = 16
export const COMPUTER_BATCH_WAIT_MAX_MS = 15_000
// The RPC and helper calls time out at 60 s; a batch must end well before that.
export const COMPUTER_BATCH_WAIT_BUDGET_MS = 30_000
// Why: typed text is paced key by key (about 4 s per 65,000 characters), and the whole batch has 60 s in the helper.
export const COMPUTER_BATCH_TYPE_BUDGET_CHARS = 65_536
export const COMPUTER_BATCH_APPROVAL_TIMEOUT_MS = 45_000
// A batch names few apps; this only bounds a helper that keeps asking.
export const COMPUTER_BATCH_MAX_APPROVALS = 4
/** How long a caller waits for a batch: one helper call plus every approval question it may open. */
export const COMPUTER_BATCH_REQUEST_TIMEOUT_MS =
  60_000 + COMPUTER_BATCH_MAX_APPROVALS * COMPUTER_BATCH_APPROVAL_TIMEOUT_MS

/** An element index from the last observation, or a point in window-local coordinates. */
export type ComputerBatchTarget = { index: number } | { x: number; y: number }

export type ComputerBatchImageOptions = {
  maxEdge?: number
  format?: 'jpeg' | 'png'
  scale?: number
}

/** `app` on a step overrides the batch's `app`. */
export type ComputerBatchStep =
  | { do: 'observe'; app?: string }
  | {
      do: 'click'
      app?: string
      at: ComputerBatchTarget
      button?: 'left' | 'right' | 'middle'
      count?: number
      hold?: string[]
    }
  | { do: 'type'; app?: string; text: string; into?: number }
  | { do: 'key'; app?: string; combo: string }
  | { do: 'paste'; app?: string; text: string }
  | { do: 'set'; app?: string; index: number; value: string }
  | {
      do: 'scroll'
      app?: string
      at: ComputerBatchTarget
      dir: 'up' | 'down' | 'left' | 'right'
      pages?: number
    }
  | { do: 'drag'; app?: string; from: ComputerBatchTarget; to: ComputerBatchTarget }
  | { do: 'secondary'; app?: string; index: number; action: string }
  | {
      do: 'wait'
      app?: string
      until: { text?: string; windowTitle?: string; gone?: boolean }
      timeoutMs?: number
    }
  | { do: 'launch'; app?: string }

export type ComputerBatchAfter = {
  tree?: 'diff' | 'full' | 'none'
  image?: ComputerBatchImageOptions | boolean
}

export type ComputerBatchRequest = {
  /** Lets the caller stop this batch while the request is still open. */
  runId?: string
  session?: string
  worktree?: string
  app?: string
  windowId?: number
  steps: ComputerBatchStep[]
  /** One short line for a status display. Not acted on yet. */
  say?: string
  /** The observation returned with the result. Default: tree diff, no image. */
  after?: ComputerBatchAfter
  settleMaxMs?: number
}

/** Added by Orca's main process. The RPC schema is strict, so a caller cannot supply its own approvals. */
export type ComputerBatchRun = ComputerBatchRequest & {
  /** Bundle ids the user approved. When present, a batch that touches any other app runs nothing. */
  approvedApps?: string[]
  /** Ask the helper to report each step before it runs. */
  events?: boolean
  /** How long the helper waits after reporting a pointer step, so the overlay's cursor is seen moving first. */
  pointerLeadMs?: number
}

/** The app a batch was held back for. */
export type ComputerBatchApprovalRequest = { name: string; bundleId: string }

/** An app the user allowed step batches to control. */
export type ComputerBatchApprovedApp = ComputerBatchApprovalRequest

export type ComputerBatchRect = { x: number; y: number; width: number; height: number }
export type ComputerBatchPoint = { x: number; y: number }

/** Sent before a step runs. Geometry is in screen points, top-left origin, from the last read of the window. */
export type ComputerBatchStepEvent = {
  runId: string
  index: number
  count: number
  method: string
  app?: string
  point?: ComputerBatchPoint
  toPoint?: ComputerBatchPoint
  frame?: ComputerBatchRect
  window?: ComputerBatchRect
}

export type ComputerBatchStepResult = {
  ok: boolean
  code?: string
  note?: string
}

export type ComputerBatchInterruption = 'user_input' | 'user_stop' | 'needs_approval' | 'blocked'

export type ComputerBatchImage = {
  data?: string
  path?: string
  format: 'png' | 'jpeg'
  width: number
  height: number
  scale: number
}

export type ComputerBatchState = {
  app: string
  pid: number
  window: string
  windowId: number | null
  tree: string
  isDiff: boolean
  elementCount: number
  focusedElement: number | null
  image?: ComputerBatchImage
  /** Why an image that was asked for is missing. */
  imageNote?: string
}

export type ComputerBatchTimings = {
  /** Per step that ran, measured in the helper. */
  stepMs: number[]
  settleMs: number
  observeMs: number
  /** False when the window was still changing at the settle cap. */
  settled: boolean
  /** Whole batch inside the helper. */
  helperMs: number
  /** Time between the sidecar sending the batch and reading its reply, minus helperMs. */
  transportMs: number
}

export type ComputerBatchResult = {
  runId: string
  /** One per step that ran; a batch stops at its first failure. */
  results: ComputerBatchStepResult[]
  stoppedAt?: number
  interrupted?: ComputerBatchInterruption
  /** With `needs_approval`: the app the user has not approved. */
  approval?: ComputerBatchApprovalRequest
  state?: ComputerBatchState
  /** Why no state came back, when the final read itself failed. */
  stateNote?: string
  timings: ComputerBatchTimings
}

export type ComputerCancelRunResult = {
  /** True when a running batch was told to stop. */
  cancelled: boolean
}
