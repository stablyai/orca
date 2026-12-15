// Strict sanitizer for untrusted Antigravity Swarm view.json (<= 64 KB) + metadata parser re-exports.

import type {
  SwarmPlanGoal,
  SwarmView,
  SwarmViewAttentionItem,
  SwarmViewAttentionKind,
  SwarmViewFeedbackAck,
  SwarmViewPhase,
  SwarmViewReelFrame,
  SwarmViewSeverity,
  SwarmViewWorkstream,
  SwarmViewWorkstreamState
} from './antigravity-swarm-types'
import {
  clampViewString,
  collectRawViewFileTargets,
  isPlainRecord,
  positiveViewInt,
  sanitizeViewBase,
  sanitizeViewTextItems,
  sanitizeViewThreads,
  viewRecordList,
  type SwarmViewSanitizeContext
} from './antigravity-swarm-view-actions'

export {
  localSwarmSourceAnchor,
  narratorRankOf,
  parseSwarmAnchor,
  parseSwarmMembers,
  parseSwarmPlan,
  SWARM_ANCHOR_MAX_BYTES,
  SWARM_MEMBERS_MAX_BYTES,
  SWARM_PLAN_MAX_BYTES,
  type ParsedSwarmRoster,
  type ParsedSwarmRosterMember
} from './antigravity-swarm-metadata-parsers'
export { collectRawViewFileTargets, type SwarmViewSanitizeContext }

export const SWARM_VIEW_MAX_BYTES = 64 * 1024
export const DEFAULT_SWARM_VIEW_URL_HOSTS = ['docs.google.com'] as const

const ATT_KINDS: readonly SwarmViewAttentionKind[] = [
  'decision',
  'failure',
  'review',
  'stuck',
  'quota',
  'error',
  'fyi'
]
const SEVERITIES: readonly SwarmViewSeverity[] = ['high', 'med', 'low']
const WS_STATES: readonly SwarmViewWorkstreamState[] = [
  'active',
  'blocked',
  'review',
  'queued',
  'done',
  'failed'
]

/** Sanitizes an untrusted view.json object with closed enums, bounded strings/lists, verified refs, and safe actions. */
export function sanitizeSwarmView(raw: unknown, ctx: SwarmViewSanitizeContext): SwarmView | null {
  if (!isPlainRecord(raw)) {
    return null
  }
  const urlHosts = ctx.urlHosts ?? DEFAULT_SWARM_VIEW_URL_HOSTS
  const attention: SwarmViewAttentionItem[] = []
  for (const item of viewRecordList(raw.attention, 30)) {
    const title = clampViewString(item.title, 200)
    if (!title) {
      continue
    }
    attention.push({
      ...sanitizeViewBase(item, ctx, urlHosts),
      kind: ATT_KINDS.find((k) => k === item.kind) ?? 'fyi',
      severity: SEVERITIES.find((s) => s === item.severity) ?? 'low',
      title,
      why: clampViewString(item.why, 400)
    })
  }
  attention.sort(
    (a, b) =>
      ATT_KINDS.indexOf(a.kind) - ATT_KINDS.indexOf(b.kind) ||
      SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity)
  )

  const workstreams: SwarmViewWorkstream[] = []
  for (const item of viewRecordList(raw.workstreams, 40)) {
    const title = clampViewString(item.title, 160)
    if (!title) {
      continue
    }
    workstreams.push({
      ...sanitizeViewBase(item, ctx, urlHosts),
      title,
      owners: Array.isArray(item.owners)
        ? item.owners
            .slice(0, 8)
            .map((o) => clampViewString(o, 60))
            .filter(Boolean)
        : [],
      state: WS_STATES.find((s) => s === item.state) ?? 'queued',
      note: clampViewString(item.note, 300)
    })
  }

  let goal: SwarmPlanGoal | null = null
  if (isPlainRecord(raw.goal)) {
    const title = clampViewString(raw.goal.title, 200)
    const line = clampViewString(raw.goal.line, 300)
    if (title || line) {
      goal = { title, line }
    }
  }
  let phase: SwarmViewPhase | null = null
  if (isPlainRecord(raw.phase)) {
    const label = clampViewString(raw.phase.label, 40)
    if (label) {
      phase = {
        label,
        index: positiveViewInt(raw.phase.index),
        total: positiveViewInt(raw.phase.total)
      }
    }
  }
  let feedbackAck: SwarmViewFeedbackAck | null = null
  if (isPlainRecord(raw.feedback_ack)) {
    const text = clampViewString(raw.feedback_ack.text, 300)
    if (text) {
      feedbackAck = { throughSeq: positiveViewInt(raw.feedback_ack.through_seq), text }
    }
  }
  const nowMap: Record<string, string> = {}
  if (isPlainRecord(raw.now)) {
    let count = 0
    for (const [k, v] of Object.entries(raw.now)) {
      if (count >= 64) {
        break
      }
      const key = clampViewString(k, 60)
      const val = clampViewString(v, 120)
      if (key && val) {
        nowMap[key] = val
        count += 1
      }
    }
  }
  let reel: { frames: SwarmViewReelFrame[] } | null = null
  if (isPlainRecord(raw.reel) && Array.isArray(raw.reel.frames)) {
    const frames: SwarmViewReelFrame[] = []
    for (const item of viewRecordList(raw.reel.frames, 40)) {
      const path = typeof item.path === 'string' ? item.path.slice(0, 4096) : ''
      if (path) {
        frames.push({
          path,
          seq: positiveViewInt(item.seq),
          caption: clampViewString(item.caption, 80)
        })
      }
    }
    if (frames.length > 0) {
      reel = { frames }
    }
  }

  return {
    version: positiveViewInt(raw.version) || 1,
    asOfSeq: positiveViewInt(raw.as_of_seq),
    updatedAt: clampViewString(raw.updated_at, 40),
    headline: clampViewString(raw.headline, 300),
    goal,
    runningSummary: clampViewString(raw.running_summary, 400),
    phase,
    attention,
    workstreams,
    threads: sanitizeViewThreads(raw.threads),
    now: nowMap,
    milestones: sanitizeViewTextItems(raw.milestones, ctx, urlHosts),
    risks: sanitizeViewTextItems(raw.risks, ctx, urlHosts),
    reel,
    feedbackAck
  }
}

export function parseRawSwarmViewJson(
  text: string
): { ok: true; value: Record<string, unknown> } | { ok: false; error: 'too_large' | 'invalid' } {
  if (new TextEncoder().encode(text).length > SWARM_VIEW_MAX_BYTES) {
    return { ok: false, error: 'too_large' }
  }
  try {
    const parsed: unknown = JSON.parse(text)
    return isPlainRecord(parsed) ? { ok: true, value: parsed } : { ok: false, error: 'invalid' }
  } catch {
    return { ok: false, error: 'invalid' }
  }
}
