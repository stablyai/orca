import type { NativeChatTextBlock } from '../../native-chat-types'
import { collapsedPrefix, sliceAtCodeUnitLimit } from '../../../text/surrogate-safe-text-slice'

export const PI_GOAL_CUSTOM_TYPE = 'pi-goal-event'
export const PI_GOAL_EVENT_PRESENTATION = 'pi-goal-event'
export const PI_GOAL_EVENT_FRAME_PROVIDER = 'pi'
export const PI_GOAL_EVENT_FRAME_KIND = 'custom:pi-goal-event'

export const PI_GOAL_EVENT_KINDS = [
  'active',
  'continuation',
  'paused',
  'resumed',
  'cleared',
  'budget_limited',
  'complete'
] as const

export type PiGoalEventKind = (typeof PI_GOAL_EVENT_KINDS)[number]

export type PiGoalEventUsage =
  | { tokensUsed: number; tokenBudget: number }
  | { timeUsedSeconds: number }

export type PiGoalEventDetails = {
  kind: PiGoalEventKind
  objective?: string
  usage?: PiGoalEventUsage
}

const PI_GOAL_EVENT_STATUS_LABELS: Record<PiGoalEventKind, string> = {
  active: 'active',
  continuation: 'continuing',
  paused: 'paused',
  resumed: 'resumed',
  cleared: 'cleared',
  budget_limited: 'budget reached',
  complete: 'achieved'
}

const PI_GOAL_EVENT_KIND_SET: ReadonlySet<string> = new Set(PI_GOAL_EVENT_KINDS)

/** Cap persisted objective detail so JSON-encoded provider frames stay well below the 16 KiB limit. */
const MAX_PI_GOAL_OBJECTIVE_CODE_UNITS = 2_000
const MAX_LEADING_WS_SCAN = 4_096
const PI_GOAL_OBJECTIVE_SUMMARY_CODE_UNITS = 96

// Replace non-whitespace C0/C1/DEL and bidi controls with spaces to preserve word boundaries and newlines/tabs.
/* eslint-disable no-control-regex */
const UNSAFE_CONTROL_CHARS =
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]+/g
const ALL_CONTROL_CHARS = /[\u0000-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]+/g
/* eslint-enable no-control-regex */

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function asPlainObject(value: unknown): Record<string, unknown> | null {
  return isPlainObject(value) ? value : null
}

function isNonNegativeFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
}

function isPositiveFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
}

/** Bound objective extraction in strict O(max) time without scanning or allocating over huge inputs. */
function normalizeObjective(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined
  }
  const start = value.slice(0, MAX_LEADING_WS_SCAN).search(/\S/)
  if (start === -1) {
    return undefined
  }
  const windowLimit = MAX_PI_GOAL_OBJECTIVE_CODE_UNITS + 64
  const slice = sliceAtCodeUnitLimit(value.slice(start, start + windowLimit + 1), windowLimit)
  const cleaned = slice.replace(UNSAFE_CONTROL_CHARS, ' ').trim()
  if (!cleaned) {
    return undefined
  }
  const afterWindow = start + slice.length
  const hasMoreContent =
    afterWindow < value.length &&
    value.slice(afterWindow, afterWindow + MAX_LEADING_WS_SCAN).search(/\S/) !== -1
  if (!hasMoreContent && cleaned.length <= MAX_PI_GOAL_OBJECTIVE_CODE_UNITS) {
    return cleaned
  }
  return `${sliceAtCodeUnitLimit(cleaned, MAX_PI_GOAL_OBJECTIVE_CODE_UNITS - 1)}\u2026`
}

export function isPiGoalEventKind(value: unknown): value is PiGoalEventKind {
  return typeof value === 'string' && PI_GOAL_EVENT_KIND_SET.has(value)
}

export function piGoalEventStatusText(kind: PiGoalEventKind): string {
  return PI_GOAL_EVENT_STATUS_LABELS[kind]
}

export function formatPiGoalTokens(value: number): string {
  const count = Math.max(0, Math.round(value))
  if (count >= 1_000_000) {
    return `${Math.round(count / 100_000) / 10}M`
  }
  if (count >= 1_000) {
    const thousands = Math.round(count / 100) / 10
    return thousands >= 1_000 ? `${thousands / 1_000}M` : `${thousands}K`
  }
  return String(count)
}

export function formatPiGoalElapsed(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds))
  if (total < 60) {
    return `${total}s`
  }
  const minutes = Math.floor(total / 60)
  if (minutes < 60) {
    return `${minutes}m`
  }
  const hours = Math.floor(minutes / 60)
  const remMinutes = minutes % 60
  return remMinutes ? `${hours}h ${remMinutes}m` : `${hours}h`
}

export function formatPiGoalUsage(usage: PiGoalEventUsage): string {
  if ('tokenBudget' in usage) {
    return `${formatPiGoalTokens(usage.tokensUsed)} / ${formatPiGoalTokens(usage.tokenBudget)} tokens`
  }
  return formatPiGoalElapsed(usage.timeUsedSeconds)
}

export function piGoalEventObjectiveSummary(
  objective: string,
  max = PI_GOAL_OBJECTIVE_SUMMARY_CODE_UNITS
): string {
  const bounded = sliceAtCodeUnitLimit(objective, MAX_PI_GOAL_OBJECTIVE_CODE_UNITS)
  const sanitized = bounded.replace(UNSAFE_CONTROL_CHARS, ' ')
  const collapsed = collapsedPrefix(sanitized, max)
  const truncated =
    collapsed.length > max ||
    (bounded.length < objective.length &&
      objective.slice(bounded.length, bounded.length + MAX_LEADING_WS_SCAN).search(/\S/) !== -1)
  const line = collapsed.replace(ALL_CONTROL_CHARS, ' ').trim()
  if (!truncated) {
    return line
  }
  return `${sliceAtCodeUnitLimit(line, Math.max(max - 1, 0)).trimEnd()}\u2026`
}

function parseGoalUsage(goal: Record<string, unknown>): PiGoalEventUsage | undefined {
  if (isPositiveFiniteNumber(goal.tokenBudget) && isNonNegativeFiniteNumber(goal.tokensUsed)) {
    const tokenBudget = Math.round(goal.tokenBudget)
    if (tokenBudget > 0) {
      return { tokensUsed: Math.round(goal.tokensUsed), tokenBudget }
    }
  }
  if (isNonNegativeFiniteNumber(goal.timeUsedSeconds)) {
    return { timeUsedSeconds: Math.floor(goal.timeUsedSeconds) }
  }
  return undefined
}

function buildGoalEvent(
  kind: PiGoalEventKind,
  objectiveSource: unknown,
  usageSource: Record<string, unknown> | null
): PiGoalEventDetails {
  const objective = normalizeObjective(objectiveSource)
  const usage = usageSource ? parseGoalUsage(usageSource) : undefined
  return {
    kind,
    ...(objective ? { objective } : {}),
    ...(usage ? { usage } : {})
  }
}

/** Parse raw `pi-goal-event` extension details; returns null on malformed payloads so callers fall back to content. */
export function parsePiGoalEventDetails(details: unknown): PiGoalEventDetails | null {
  const record = asPlainObject(details)
  if (!record || !isPiGoalEventKind(record.kind)) {
    return null
  }
  if (record.goal === undefined || record.goal === null) {
    return { kind: record.kind }
  }
  const goal = asPlainObject(record.goal)
  if (
    !goal ||
    (goal.objective !== undefined && goal.objective !== null && typeof goal.objective !== 'string')
  ) {
    return null
  }
  return buildGoalEvent(record.kind, goal.objective, goal)
}

export function piGoalEventSummaryText(
  event: PiGoalEventDetails,
  labels?: { prefix?: string; status?: string; objectiveSummary?: string; usage?: string }
): string {
  const prefix = labels?.prefix ?? 'Goal'
  const status = labels?.status ?? piGoalEventStatusText(event.kind)
  const head = `${prefix} (${status})`
  const objective =
    labels?.objectiveSummary ??
    (event.objective ? piGoalEventObjectiveSummary(event.objective) : '')
  const usage = labels?.usage ?? (event.usage ? formatPiGoalUsage(event.usage) : '')
  const main = objective ? `${head}: ${objective}` : head
  return usage ? `${main} \u00b7 ${usage}` : main
}

export function readPiGoalEventFrame(
  frame: NativeChatTextBlock['providerFrame']
): PiGoalEventDetails | null {
  if (
    frame?.provider !== PI_GOAL_EVENT_FRAME_PROVIDER ||
    frame.kind !== PI_GOAL_EVENT_FRAME_KIND ||
    frame.payload.truncated
  ) {
    return null
  }
  try {
    const parsed = asPlainObject(JSON.parse(frame.payload.head))
    if (
      !parsed ||
      !isPiGoalEventKind(parsed.kind) ||
      (parsed.objective !== undefined && typeof parsed.objective !== 'string')
    ) {
      return null
    }
    return buildGoalEvent(parsed.kind, parsed.objective, asPlainObject(parsed.usage))
  } catch {
    return null
  }
}
