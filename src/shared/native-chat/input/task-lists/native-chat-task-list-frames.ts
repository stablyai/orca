import { isRecord } from '../../../agent-status/child-work/agent-status-child-work-value-guards'
import { normalizeNativeChatTaskList } from './native-chat-task-list'
import { CODEX_PLAN_UPDATED_FRAME_KIND } from '../../transcript/notices/native-chat-provider-frame-summary'
import type { NativeChatMessage } from '../../native-chat-types'

type TaskListFrame = {
  provider: string
  kind: string
  payload: { head: string; truncated: boolean }
}
type AcpPlanFrame =
  | { kind: 'items'; input: { planId: string; steps: { title: string; status: unknown }[] } }
  | { kind: 'removed'; planId: string }

/** Cross-turn plan ID for standard ACP `plan` updates (distinct from named `acp-plan:<id>`). */
export const ACP_STANDARD_PLAN_ID = 'acp-plan-default'
export const acpNamedPlanId = (planId: string): string | undefined =>
  planId.trim() ? `acp-plan:${planId.trim()}` : undefined

/** Agents whose ACP plans are task lists; their dialects set `structuredPlanTasks`. */
export const ACP_TASK_LIST_PLAN_PROVIDERS: readonly string[] = ['antigravity', 'omp']
const ACP_PLAN_KINDS = new Set(['plan', 'plan_update', 'plan_removed'])
const scopedId = (v: unknown): string | undefined =>
  typeof v === 'string' ? acpNamedPlanId(v) : undefined

export const isTaskListProviderFrame = (frame: { provider: string; kind: string } | undefined) =>
  Boolean(
    frame &&
    ((frame.provider === 'codex' && frame.kind === CODEX_PLAN_UPDATED_FRAME_KIND) ||
      (ACP_TASK_LIST_PLAN_PROVIDERS.includes(frame.provider) && ACP_PLAN_KINDS.has(frame.kind)))
  )

function itemsFrame(planId: string, entries: readonly unknown[]): AcpPlanFrame {
  const steps = entries.flatMap((entry) => {
    const title = isRecord(entry) && typeof entry.content === 'string' ? entry.content.trim() : ''
    return isRecord(entry) && title ? [{ title, status: entry.status }] : []
  })
  return steps.length > 0
    ? { kind: 'items', input: { planId, steps } }
    : { kind: 'removed', planId }
}

export function readAcpPlanFrame(frame: TaskListFrame | undefined): AcpPlanFrame | null {
  if (
    !frame ||
    !ACP_TASK_LIST_PLAN_PROVIDERS.includes(frame.provider) ||
    !ACP_PLAN_KINDS.has(frame.kind) ||
    frame.payload.truncated
  ) {
    return null
  }
  let payload: unknown
  try {
    payload = JSON.parse(frame.payload.head)
  } catch {
    return null
  }
  if (!isRecord(payload)) {
    return null
  }
  if (frame.kind === 'plan_removed') {
    const planId = scopedId(payload.planId)
    return planId ? { kind: 'removed', planId } : null
  }
  if (frame.kind === 'plan') {
    return Array.isArray(payload.entries) ? itemsFrame(ACP_STANDARD_PLAN_ID, payload.entries) : null
  }
  const plan = isRecord(payload.plan) ? payload.plan : null
  const planId = scopedId(plan?.planId)
  if (!plan || !planId) {
    return null
  }
  return plan.type === 'markdown' || plan.type === 'file'
    ? { kind: 'removed', planId }
    : plan.type === 'items' && Array.isArray(plan.entries)
      ? itemsFrame(planId, plan.entries)
      : null
}

const messageFrame = (message: NativeChatMessage): TaskListFrame | undefined =>
  message.role === 'system' && message.blocks.length === 1 && message.blocks[0]?.type === 'text'
    ? message.blocks[0].providerFrame
    : undefined

const removedPlanIds = new WeakMap<NativeChatMessage, string | null>()
export function removedTaskListPlanId(message: NativeChatMessage): string | null {
  if (message.role !== 'system') {
    return null
  }
  if (!removedPlanIds.has(message)) {
    const parsed = readAcpPlanFrame(messageFrame(message))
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
  const isCodex =
    frame?.provider === 'codex' &&
    frame.kind === CODEX_PLAN_UPDATED_FRAME_KIND &&
    !frame.payload.truncated &&
    Boolean(normalizeNativeChatTaskList('update_plan', frame.payload.head))
  const acpPlan = isCodex ? null : readAcpPlanFrame(frame)
  const projected: NativeChatMessage = isCodex
    ? {
        ...message,
        role: 'assistant',
        blocks: [
          { type: 'tool-call', name: 'update_plan', input: frame.payload.head, state: 'completed' }
        ]
      }
    : acpPlan?.kind === 'items'
      ? {
          ...message,
          role: 'assistant',
          blocks: [
            { type: 'tool-call', name: 'update_steps', input: acpPlan.input, state: 'completed' }
          ]
        }
      : message
  projectedFrames.set(message, projected)
  return projected
}
