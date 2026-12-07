import { isRecord } from '../../../agent-status/child-work/agent-status-child-work-value-guards'
import { normalizeNativeChatTaskList, type NativeChatTaskList } from './native-chat-task-list'
import { CODEX_PLAN_UPDATED_FRAME_KIND } from '../../transcript/notices/native-chat-provider-frame-summary'
import type { NativeChatMessage } from '../../native-chat-types'

type TaskListProviderFrame = {
  provider: string
  kind: string
  payload: { head: string; truncated: boolean }
}

/** Cross-turn plan ID for standard ACP `plan` updates (distinct from named `acp-plan:<id>`). */
export const ACP_STANDARD_PLAN_ID = 'acp-plan-default'
export const acpNamedPlanId = (planId: string): string => `acp-plan:${planId}`

const ANTIGRAVITY_PLAN_KINDS = new Set(['plan', 'plan_update', 'plan_removed'])

export const isTaskListProviderFrame = (
  frame: { provider: string; kind: string } | undefined
): boolean =>
  Boolean(
    frame &&
    ((frame.provider === 'codex' && frame.kind === CODEX_PLAN_UPDATED_FRAME_KIND) ||
      (frame.provider === 'antigravity' && ANTIGRAVITY_PLAN_KINDS.has(frame.kind)))
  )

export type AntigravityPlanFrame =
  | {
      kind: 'items'
      input: { planId: string; steps: { title: string; status: unknown }[] }
      list: NativeChatTaskList
    }
  | { kind: 'removed'; planId: string }

const nonempty = (v: unknown): string | undefined =>
  typeof v === 'string' && v.trim() ? v.trim() : undefined

// Anchor to top-level `"plan":{...}` in truncated >16 KiB frames so `_meta` or item text cannot false-match.
const TRUNCATED_PLAN_REPLACEMENT_RE =
  /^\s*\{\s*(?:"sessionUpdate"\s*:\s*"plan_update"\s*,\s*)?"plan"\s*:\s*\{\s*(?:"type"\s*:\s*"(?:markdown|file)"\s*,\s*"planId"\s*:\s*("(?:[^"\\]|\\.)*")|"planId"\s*:\s*("(?:[^"\\]|\\.)*")\s*,\s*"type"\s*:\s*"(?:markdown|file)")/

function itemsFrame(planId: string, entries: readonly unknown[]): AntigravityPlanFrame | null {
  if (entries.length === 0) {
    return { kind: 'removed', planId }
  }
  const steps = entries.flatMap((entry) => {
    const title = isRecord(entry) ? nonempty(entry.content) : undefined
    return isRecord(entry) && title ? [{ title, status: entry.status }] : []
  })
  const input = { planId, steps }
  const list = normalizeNativeChatTaskList('update_steps', input)
  return list && list.tasks.length > 0 ? { kind: 'items', input, list } : null
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

export function readAntigravityPlanFrame(
  frame: TaskListProviderFrame | undefined
): AntigravityPlanFrame | null {
  if (!frame || frame.provider !== 'antigravity' || !ANTIGRAVITY_PLAN_KINDS.has(frame.kind)) {
    return null
  }
  if (frame.payload.truncated) {
    const match =
      frame.kind === 'plan_update' ? TRUNCATED_PLAN_REPLACEMENT_RE.exec(frame.payload.head) : null
    const id = nonempty(match?.[1] || match?.[2] ? parseJson((match[1] ?? match[2])!) : null)
    return id ? { kind: 'removed', planId: acpNamedPlanId(id) } : null
  }
  const payload = parseJson(frame.payload.head)
  if (!isRecord(payload)) {
    return null
  }
  if (frame.kind === 'plan_removed') {
    const id = nonempty(payload.planId)
    return id ? { kind: 'removed', planId: acpNamedPlanId(id) } : null
  }
  if (frame.kind === 'plan') {
    return Array.isArray(payload.entries) ? itemsFrame(ACP_STANDARD_PLAN_ID, payload.entries) : null
  }
  const plan = isRecord(payload.plan) ? payload.plan : null
  const id = nonempty(plan?.planId)
  if (!plan || !id) {
    return null
  }
  const scoped = acpNamedPlanId(id)
  if (plan.type === 'markdown' || plan.type === 'file') {
    return { kind: 'removed', planId: scoped }
  }
  return plan.type === 'items' && Array.isArray(plan.entries)
    ? itemsFrame(scoped, plan.entries)
    : null
}

const messageFrame = (message: NativeChatMessage): TaskListProviderFrame | undefined =>
  message.role === 'system' && message.blocks.length === 1 && message.blocks[0]?.type === 'text'
    ? message.blocks[0].providerFrame
    : undefined

const removedPlanIds = new WeakMap<NativeChatMessage, string | null>()

/** The scoped plan ID cleared by a hidden Antigravity `plan_removed` / replacement frame, if any. */
export function removedTaskListPlanId(message: NativeChatMessage): string | null {
  if (message.role !== 'system') {
    return null
  }
  if (!removedPlanIds.has(message)) {
    const parsed = readAntigravityPlanFrame(messageFrame(message))
    removedPlanIds.set(message, parsed?.kind === 'removed' ? parsed.planId : null)
  }
  return removedPlanIds.get(message) ?? null
}

export const isTaskListControlFrameMessage = (message: NativeChatMessage): boolean =>
  removedTaskListPlanId(message) !== null

const projectedFrames = new WeakMap<NativeChatMessage, NativeChatMessage>()

/** Project after tool folding so a notification never takes another call's result. */
export function projectNativeChatTaskListFrames(
  messages: readonly NativeChatMessage[]
): NativeChatMessage[] {
  return messages.map(projectNativeChatTaskListFrame)
}

export function projectNativeChatTaskListFrame(message: NativeChatMessage): NativeChatMessage {
  if (message.role !== 'system') {
    return message
  }
  const cached = projectedFrames.get(message)
  if (cached) {
    return cached
  }
  const frame = messageFrame(message)
  const codex =
    frame?.provider === 'codex' &&
    frame.kind === CODEX_PLAN_UPDATED_FRAME_KIND &&
    !frame.payload.truncated &&
    normalizeNativeChatTaskList('update_plan', frame.payload.head)
  const agy = codex ? null : readAntigravityPlanFrame(frame)
  const call = codex
    ? {
        type: 'tool-call' as const,
        name: 'update_plan',
        input: frame.payload.head,
        state: 'completed' as const
      }
    : agy?.kind === 'items'
      ? {
          type: 'tool-call' as const,
          name: 'update_steps',
          input: agy.input,
          state: 'completed' as const
        }
      : null
  const projected: NativeChatMessage = call
    ? { ...message, role: 'assistant', blocks: [call] }
    : message
  projectedFrames.set(message, projected)
  return projected
}
