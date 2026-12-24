import type { ParsedAgentStatusPayload } from '../contracts/agent-status-types'

const COMPOSER_RULE_RE = /^\s*─{8,}\s*$/
const ACTIVITY_PIPE_RE = /^\s*│/
const BUSY_ACTIVITY_HEADER_RE = /^\s*●\s+.+…\s+\d/
const BUSY_PLACEHOLDER = 'Write to the model; it reads this before its next step'
const IDLE_PLACEHOLDER = 'Ask anything · / commands · @ files'
const BUSY_FOOTER = 'enter queues a message'
const IDLE_FOOTER = '? for shortcuts'

/** Grace window after `post_turn` before a sustained busy screen counts as a queued follow-up turn. */
export const FREEHAND_QUEUED_TURN_GRACE_MS = 250

export type FreehandScreenActivity = 'working' | 'idle'

export type FreehandPreviousStatus = {
  state: ParsedAgentStatusPayload['state']
  agentType?: string
  prompt?: string
  model?: string
  receivedAt?: number
  turnEndedAt?: number
  turnCompletedAt?: number
}

function hasBusyActivityHeaderAboveRule(lines: readonly string[], topRule: number): boolean {
  let idx = topRule - 1
  // Freehand's busy layout places a 1-row spacer between activity and the top composer rule.
  if (idx >= 0 && lines[idx]!.trim().length === 0) {
    idx -= 1
  }
  // Skip optional bash command / live tail / queued-message detail lines (` │ ...`).
  const minIdx = Math.max(0, idx - 12)
  while (idx >= minIdx && ACTIVITY_PIPE_RE.test(lines[idx]!)) {
    idx -= 1
  }
  return idx >= 0 && BUSY_ACTIVITY_HEADER_RE.test(lines[idx]!)
}

/**
 * Reads Freehand's live composer frame (anchored by its bottom two `─` rules), ignoring any
 * conversation scrollback above it.
 */
export function readFreehandScreenActivity(
  lines: readonly string[]
): FreehandScreenActivity | null {
  let lastNonEmpty = lines.length - 1
  while (lastNonEmpty >= 0 && lines[lastNonEmpty]!.trim().length === 0) {
    lastNonEmpty -= 1
  }
  if (lastNonEmpty < 3) {
    return null
  }
  let bottomRule = -1
  const minBottomRule = Math.max(0, lastNonEmpty - 6)
  for (let i = lastNonEmpty; i >= minBottomRule; i -= 1) {
    if (COMPOSER_RULE_RE.test(lines[i]!)) {
      bottomRule = i
      break
    }
  }
  if (bottomRule < 2) {
    return null
  }
  let topRule = -1
  const minTopRule = Math.max(0, bottomRule - 14)
  for (let i = bottomRule - 1; i >= minTopRule; i -= 1) {
    if (COMPOSER_RULE_RE.test(lines[i]!)) {
      topRule = i
      break
    }
  }
  if (topRule === -1 || bottomRule - topRule < 2) {
    return null
  }
  const footerLine = lines[bottomRule + 1] ?? ''
  if (footerLine.includes(BUSY_FOOTER)) {
    return 'working'
  }
  if (footerLine.includes(IDLE_FOOTER)) {
    return 'idle'
  }
  for (let i = topRule + 1; i < bottomRule; i += 1) {
    const line = lines[i]!
    if (line.includes(BUSY_PLACEHOLDER)) {
      return 'working'
    }
    if (line.includes(IDLE_PLACEHOLDER)) {
      return 'idle'
    }
  }
  if (hasBusyActivityHeaderAboveRule(lines, topRule)) {
    return 'working'
  }
  return null
}

/**
 * Tracks Freehand's TUI activity state because Freehand has no pre-turn hook: thinking and
 * text-only turns only show in the composer/activity rows until `pre_bash` or `post_turn` fires.
 */
export class FreehandScreenStatusTracker {
  private lastScreen: FreehandScreenActivity | null = null

  observe(
    readScreen: () => readonly string[],
    readStatus: () => FreehandPreviousStatus | undefined,
    screenState: { insideFrame: boolean; hasPartialEscapeTail: boolean },
    outputObservedAt: number
  ): ParsedAgentStatusPayload | null {
    if (screenState.insideFrame || screenState.hasPartialEscapeTail) {
      return null
    }
    const activity = readFreehandScreenActivity(readScreen())
    if (!activity) {
      return null
    }
    const previous = readStatus()
    const previousIsFreehand = previous?.agentType === 'freehand'
    const previousScreen = this.lastScreen
    this.lastScreen = activity

    if (activity === 'working') {
      if (previousIsFreehand && previous.state === 'working') {
        return null
      }
      if (previousIsFreehand && previous.state === 'done') {
        const settledAt = Math.max(
          previous.turnEndedAt ?? 0,
          previous.turnCompletedAt ?? 0,
          previous.receivedAt ?? 0
        )
        // Ignore pre-post_turn frames queued before the turn settled.
        if (outputObservedAt <= settledAt) {
          return null
        }
        // Wait briefly if the screen never visited idle (distinguishes a trailing repaint from a queued follow-up turn).
        if (
          previousScreen === 'working' &&
          outputObservedAt < settledAt + FREEHAND_QUEUED_TURN_GRACE_MS
        ) {
          return null
        }
      }
      return {
        state: 'working',
        agentType: 'freehand',
        prompt: '',
        ...(previousIsFreehand && previous.model ? { model: previous.model } : {})
      }
    }

    // Idle screen: Freehand runs post_turn synchronously before clearing busy, so normal turns are
    // already `done`. Only emit `done` when we observed a busy turn that ended without post_turn
    // (e.g. Esc interrupt, error, or disabled hooks).
    if (
      previousScreen === 'working' &&
      previousIsFreehand &&
      previous.state === 'working' &&
      outputObservedAt > (previous.receivedAt ?? 0)
    ) {
      return {
        state: 'done',
        agentType: 'freehand',
        prompt: previous.prompt ?? '',
        ...(previous.model ? { model: previous.model } : {})
      }
    }
    return null
  }
}
