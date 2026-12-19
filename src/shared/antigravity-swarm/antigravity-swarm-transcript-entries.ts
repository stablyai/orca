// Swarm member status derivation, system attention alerts (quota/error/stuck/approval),
// and bounded backward-paged transcript step extraction.

import {
  describeToolCall,
  oneLineSummary,
  thinkingHeadingOf,
  type SwarmTranscriptSummary
} from './antigravity-swarm-transcript-summary'
import type {
  SwarmAttentionItem,
  SwarmMember,
  SwarmMemberFailure,
  SwarmMemberStatus,
  SwarmMemberTranscriptEntry
} from './antigravity-swarm-types'

export const SWARM_STUCK_MS = 10 * 60 * 1000
export const SWARM_STEP_ERROR_SETTLE_MS = 60 * 1000

const QUOTA_RE = /RESOURCE_EXHAUSTED|quota|\b429\b|exhausted your capacity|rate.?limit/i
const MAX_ENTRY_TEXT_LEN = 4000
const MAX_ENTRY_THINKING_LEN = 2000

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function deriveSwarmMemberStatus(
  member: { killed: boolean; phase?: string; desiredState?: string; wakeMode: string },
  summary: SwarmTranscriptSummary | null
): SwarmMemberStatus {
  if (member.killed) {
    return 'killed'
  }
  const phase = (member.phase ?? '').toUpperCase()
  const desired = (member.desiredState ?? '').toUpperCase()
  if (phase === 'STOPPED' || desired === 'STOPPED') {
    return 'stopped'
  }
  if (summary && typeof summary.idle === 'boolean') {
    return summary.idle ? 'waiting' : 'working'
  }
  const wake = member.wakeMode.toLowerCase()
  if (wake === 'mentions' || wake === 'anything' || wake === 'all' || wake === 'any') {
    return 'waiting'
  }
  return 'working'
}

export function computeSwarmStepFailure(
  summary: SwarmTranscriptSummary | null,
  now: number
): SwarmMemberFailure | null {
  const last = summary?.last
  if (!last) {
    return null
  }
  const modelError = last.type === 'ERROR_MESSAGE'
  const settledToolError =
    last.status === 'ERROR' && now - (summary.mtime || 0) >= SWARM_STEP_ERROR_SETTLE_MS
  if (!modelError && !settledToolError) {
    return null
  }
  const text = last.error || (modelError ? 'model error' : 'step failed')
  return { kind: QUOTA_RE.test(text) ? 'quota' : 'error', text }
}

/** Computes system-level attention alerts (quota/error/stuck/approval) strictly from roster + transcripts. */
export function computeSwarmSystemAttention(
  members: readonly Pick<
    SwarmMember,
    | 'name'
    | 'conversationId'
    | 'role'
    | 'killed'
    | 'narrator'
    | 'roleWorker'
    | 'status'
    | 'failure'
    | 'background'
    | 'transcriptMtime'
    | 'approvalPending'
    | 'replied'
    | 'replyAsk'
  >[],
  now: number
): SwarmAttentionItem[] {
  const out: SwarmAttentionItem[] = []
  for (const m of members) {
    if (m.killed || m.narrator || m.roleWorker) {
      continue
    }
    if (m.failure) {
      out.push({
        id: `sys-${m.name}-${m.failure.kind}`,
        kind: m.failure.kind,
        member: m.name,
        conversationId: m.conversationId,
        text: `${m.name}: last step failed (${m.failure.kind === 'quota' ? 'quota' : 'error'})`,
        detail: m.failure.text
      })
    } else if (m.approvalPending) {
      out.push({
        id: `sys-${m.name}-approval`,
        kind: 'approval',
        member: m.name,
        conversationId: m.conversationId,
        text: `${m.name}: waiting for approval or answer`,
        detail: ''
      })
    } else if (m.role === 'coordinator' && m.status === 'waiting' && m.replied && m.replyAsk) {
      out.push({
        id: `sys-${m.name}-approval`,
        kind: 'approval',
        member: m.name,
        conversationId: m.conversationId,
        text: `${m.name}: waiting for your answer`,
        detail: m.replyAsk
      })
    } else if (
      m.status === 'working' &&
      !m.background &&
      m.transcriptMtime > 0 &&
      now - m.transcriptMtime > SWARM_STUCK_MS
    ) {
      out.push({
        id: `sys-${m.name}-stuck`,
        kind: 'stuck',
        member: m.name,
        conversationId: m.conversationId,
        text: `${m.name}: no progress, and not waiting on the board`,
        detail: '',
        since: m.transcriptMtime
      })
    }
  }
  return out
}

/** Extracts bounded transcript entries with backward pagination by `beforeStep` and `limit` (1..500). */
export function extractSwarmMemberTranscriptEntries(
  lines: readonly string[],
  options: { limit?: number; beforeStep?: number } = {}
): { totalSteps: number; entries: SwarmMemberTranscriptEntry[]; hasMore: boolean } {
  const limit = Math.min(500, Math.max(1, Math.floor(options.limit ?? 100)))
  const beforeStep =
    typeof options.beforeStep === 'number' &&
    Number.isInteger(options.beforeStep) &&
    options.beforeStep >= 0
      ? options.beforeStep
      : undefined

  const parsed: SwarmMemberTranscriptEntry[] = []
  let maxStepIndex = -1

  for (let i = 0; i < lines.length; i += 1) {
    let step: unknown
    try {
      step = JSON.parse(lines[i])
    } catch {
      continue
    }
    if (!isRecord(step)) {
      continue
    }
    const rawStepIndex = typeof step.step_index === 'number' ? step.step_index : Number.NaN
    const stepIndex = Number.isInteger(rawStepIndex) && rawStepIndex >= 0 ? rawStepIndex : i
    if (stepIndex > maxStepIndex) {
      maxStepIndex = stepIndex
    }
    if (beforeStep !== undefined && stepIndex >= beforeStep) {
      continue
    }
    const type = typeof step.type === 'string' ? step.type : ''
    const status = typeof step.status === 'string' ? step.status : ''
    const calls = Array.isArray(step.tool_calls) ? step.tool_calls : []
    const toolNames = calls
      .map((c) => (isRecord(c) && typeof c.name === 'string' ? c.name : ''))
      .filter(Boolean)
    const error =
      typeof step.error === 'string' && step.error ? oneLineSummary(step.error, 400) : undefined
    const rawContent = typeof step.content === 'string' ? step.content : ''
    const rawThinking = typeof step.thinking === 'string' ? step.thinking : ''
    const text = rawContent ? rawContent.slice(0, MAX_ENTRY_TEXT_LEN) : undefined
    const thinking = rawThinking ? rawThinking.slice(0, MAX_ENTRY_THINKING_LEN) : undefined

    let summary = type
    if (error) {
      summary = error
    } else if (calls.length > 0) {
      summary = calls.map(describeToolCall).filter(Boolean).join(', ')
    } else if (thinking) {
      summary = thinkingHeadingOf(thinking) || oneLineSummary(thinking, 120)
    } else if (text) {
      summary = oneLineSummary(text, 120)
    }

    parsed.push({
      stepIndex,
      type,
      status,
      summary,
      ...(text ? { text } : {}),
      ...(thinking ? { thinking } : {}),
      ...(toolNames.length > 0 ? { toolNames } : {}),
      ...(error ? { error } : {})
    })
  }

  const totalSteps = Math.max(lines.length, maxStepIndex + 1)
  const start = Math.max(0, parsed.length - limit)
  return { totalSteps, entries: parsed.slice(start), hasMore: start > 0 }
}
