import type { PlacementExplanation } from '../hosts/host-placement-explain'

type LinkedItem = {
  number: number
  title: string
  chatTitle: string | null
  /** Set only when the item isn't the caller's own; absent from older hosts. */
  otherBotOwner?: { botId: string; name: string | null }
}

type LaunchChoice = {
  agent?: string | null
  model?: string | null
  effort?: string | null
}

export type WorkerStartReceipt = {
  /** A start on a paired server whose outcome is unknown names no Run here. */
  runId?: string
  run?: { id: string; objective: string; created: boolean }
  taskId: string
  dispatchId: string
  /** The paired server the worker was placed on. */
  server?: { environmentId?: string; name: string }
  state: string
  stage?: string
  turnStart?: string
  failedStage?: string
  /** Null when a paired server's start recorded no error. */
  lastError?: string | null
  /** Set when the worker reported before its start was confirmed. */
  workerOutcome?: 'succeeded' | 'failed'
  timeoutMs?: number
  readyBy?: string
  blockedReason?: string
  screen?: string
  setup?: { state: string }
  mode?: { mode?: string; preferred?: string; detail: string }
  launch?: { requested?: LaunchChoice; effective?: LaunchChoice | null }
  warning?: string
  effects?: unknown[]
  residualResources?: unknown[]
  recovery?: string
  nextCommands?: string[]
  next?: string
  /** `--item`: the item the worker was linked to. */
  linkedItem?: LinkedItem
  /** Whether to keep it open when the caller asked nothing; older hosts send none. */
  keepOpenByDefault?: boolean
  /** `--for`: whether the worker was linked to that question, and why not. */
  forQuestion?: { question: string; linked: boolean; why?: string }
  /** Started without `--for` by a caller holding an unanswered question. */
  openQuestion?: string
  /** Terminals in use on the worker's computer, sent only near its cap. */
  terminals?: string
  /** What placement did to find room (woke or made a pool member). */
  placementNote?: string
  /** A start on another host: the coordinator account it runs on, or why it runs on the host's own login. */
  accountNote?: string
  /** Why a selector placed it there, and why not each other matching host. */
  placement?: PlacementExplanation
  /** A resumed start: the branch it continues on. */
  restoredBranch?: string
}

/** A send a finished worker took as its next Task: worker-start's receipt plus where it went. */
export type WorkerFollowUpReceipt = WorkerStartReceipt & {
  delivery: 'follow_up' | 'reopened' | 'started_fresh'
  followUpOf: string
}
