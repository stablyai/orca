// Pure Antigravity Swarm transcript summarization, turn-end detection, and approval detection.

import {
  applyUndeliveredStopsToBackgroundCommands,
  extractRunningBackgroundCommands,
  stopNoticeFromMessage,
  type UndeliveredStopNotice
} from './antigravity-swarm-background-commands'

export {
  applyUndeliveredStopsToBackgroundCommands,
  extractRunningBackgroundCommands,
  stopNoticeFromMessage,
  type UndeliveredStopNotice
}
export {
  computeSwarmStepFailure,
  computeSwarmSystemAttention,
  deriveSwarmMemberStatus,
  extractSwarmMemberTranscriptEntries,
  SWARM_STEP_ERROR_SETTLE_MS,
  SWARM_STUCK_MS
} from './antigravity-swarm-transcript-entries'

const BOARD_ACTIVITY: Readonly<Record<string, string>> = {
  swarm_wait: 'Waiting for posts',
  read_board: 'Reading the board',
  post_message: 'Posting to the board'
}
const FILE_VERBS: Readonly<Record<string, string>> = {
  read_file: 'Read',
  write_file: 'Write',
  edit_file: 'Edit'
}
const APPROVAL_TOOLS = new Set(['ask_permission', 'ask_question'])

export type TranscriptStepFailureInfo = { type: string; status: string; error: string }

export type SwarmTranscriptSummary = {
  steps: number
  activity: string
  activityKind: 'tool' | 'thinking' | ''
  last: TranscriptStepFailureInfo | null
  idle: boolean
  background: boolean
  replied: boolean
  replyAsk: string
  approvalPending: boolean
  approvalDetail: string
  mtime: number
  bgCommands: [taskId: string, label: string][]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function unquote(value: unknown): string {
  if (typeof value !== 'string') {
    return value == null ? '' : String(value)
  }
  const trimmed = value.trim()
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      return String(JSON.parse(trimmed))
    } catch {
      return trimmed.slice(1, -1)
    }
  }
  return trimmed
}

export function oneLineSummary(value: string, maxLen = 96): string {
  const out = value
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
  return out.length > maxLen ? `${out.slice(0, maxLen - 1).trimEnd()}…` : out
}

function pathBasename(filePath: string): string {
  const normalized = filePath.replace(/[\\/]+$/, '')
  const slash = Math.max(normalized.lastIndexOf('/'), normalized.lastIndexOf('\\'))
  return slash !== -1 ? normalized.slice(slash + 1) : normalized
}

export function describeToolCall(tc: unknown): string {
  if (!isRecord(tc)) {
    return ''
  }
  const name = typeof tc.name === 'string' ? tc.name : ''
  if (!name) {
    return ''
  }
  if (Object.hasOwn(BOARD_ACTIVITY, name)) {
    return BOARD_ACTIVITY[name]
  }
  const args = isRecord(tc.args) ? tc.args : {}
  const summary = unquote(args.toolSummary) || unquote(args.toolAction)
  if (summary) {
    return oneLineSummary(summary)
  }
  const filePath = unquote(args.Path || args.AbsolutePath || args.TargetFile)
  if (filePath && Object.hasOwn(FILE_VERBS, name)) {
    return `${FILE_VERBS[name]} ${pathBasename(filePath)}`
  }
  if (name === 'code_search' && args.Query) {
    return oneLineSummary(`Search ${unquote(args.Query)}`)
  }
  if (name === 'swarm' && args.action) {
    return oneLineSummary(`swarm ${unquote(args.action)} ${unquote(args.name)}`)
  }
  return name
}

export function thinkingHeadingOf(thinking: unknown): string {
  if (typeof thinking !== 'string') {
    return ''
  }
  const matches = [...thinking.matchAll(/(?:^|\n)\s*\*\*([^*\n]{3,96})\*\*\s*(?=\n|$)/g)]
  const last = matches.at(-1)
  return last ? oneLineSummary(last[1]) : ''
}

function parseStep(line: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(line)
    return isRecord(parsed) ? parsed : null
  } catch {
    return null
  }
}

/** Whether the transcript's newest step ends a turn (final reply with 0 tool calls, or completed swarm_wait). */
export function isTranscriptTurnEnded(lines: readonly string[]): boolean {
  const results: Record<string, unknown>[] = []
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const step = parseStep(lines[i])
    if (!step) {
      return false
    }
    if (step.type === 'GENERIC') {
      results.unshift(step)
      continue
    }
    if (step.type !== 'PLANNER_RESPONSE') {
      return false
    }
    const calls = Array.isArray(step.tool_calls) ? step.tool_calls : []
    if (calls.length === 0) {
      return results.length === 0
    }
    const waitIdx = calls.findIndex((c) => isRecord(c) && c.name === 'swarm_wait')
    return waitIdx !== -1 && results.length >= calls.length && results[waitIdx]?.status === 'DONE'
  }
  return false
}

function finalReplyText(lines: readonly string[]): string | null {
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const step = parseStep(lines[i])
    if (!step) {
      return null
    }
    const calls = Array.isArray(step.tool_calls) ? step.tool_calls : []
    return step.type === 'PLANNER_RESPONSE' && calls.length === 0
      ? typeof step.content === 'string'
        ? step.content
        : ''
      : null
  }
  return null
}

/** Extracts the last user-directed question from a final reply, ignoring code/quotes/links/tables. */
export function extractReplyQuestion(text: string): string {
  const plain = String(text || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/^[ \t]*<details\b[\s\S]*?<\/details>/gim, ' ')
    .replace(/^[ \t]*>.*$/gm, ' ')
    .replace(/^[ \t]*\|.*\|[ \t]*$/gm, ' ')
    .replace(/^[ \t]*#{1,6}\s+.*$/gm, ' ')
    .replace(/`([^`\n]*)`/g, (_, s: string) => s.replace(/\?/g, ''))
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/"[^"\n]*"|“[^”\n]*”/g, ' ')
    .replace(
      /(^|[\s(])'([^'\n]*)'(?=[\s.,;:!?)]|$)/g,
      (_, pre: string, s: string) => `${pre}'${s.replace(/\?/g, '')}'`
    )
    .replace(/\*\*|__/g, '')
  const questions = plain
    .split(/\n+|(?<=[.!?])\s+/)
    .map((x) => x.replace(/^[\s*-]+/, '').trim())
    .filter((x) => x.endsWith('?') && x.length > 3)
  const last = questions.at(-1)
  return last ? oneLineSummary(last, 200) : ''
}

function detectPendingApproval(lines: readonly string[]): { pending: boolean; detail: string } {
  const results: Record<string, unknown>[] = []
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const step = parseStep(lines[i])
    if (!step) {
      continue
    }
    if (step.type === 'GENERIC') {
      results.unshift(step)
      continue
    }
    if (step.type !== 'PLANNER_RESPONSE') {
      return { pending: false, detail: '' }
    }
    const calls = Array.isArray(step.tool_calls) ? step.tool_calls : []
    for (let idx = 0; idx < calls.length; idx += 1) {
      const call = calls[idx]
      if (!isRecord(call) || typeof call.name !== 'string' || !APPROVAL_TOOLS.has(call.name)) {
        continue
      }
      const res = results[idx]
      const resStatus = typeof res?.status === 'string' ? res.status : ''
      if (!res || (resStatus !== 'DONE' && resStatus !== 'ERROR')) {
        return { pending: true, detail: describeToolCall(call) }
      }
    }
    return { pending: false, detail: '' }
  }
  return { pending: false, detail: '' }
}

function lastLabeledToolCall(calls: readonly unknown[]): string {
  for (let i = calls.length - 1; i >= 0; i -= 1) {
    const label = describeToolCall(calls[i])
    if (label.length > 0) {
      return label
    }
  }
  return ''
}

/** Summarizes a member's transcript tail into live activity, idle/background status, and failure state. */
export function summarizeSwarmTranscriptLines(
  lines: readonly string[],
  totalLines: number,
  mtime: number,
  undeliveredStops: readonly UndeliveredStopNotice[] = []
): SwarmTranscriptSummary {
  let steps = totalLines
  let activity = ''
  let activityKind: 'tool' | 'thinking' | '' = ''
  let last: TranscriptStepFailureInfo | null = null

  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const step = parseStep(lines[i])
    if (!step) {
      continue
    }
    const stepIndex = typeof step.step_index === 'number' ? step.step_index : Number.NaN
    if (!last && Number.isFinite(stepIndex) && stepIndex >= 0) {
      steps = Math.max(steps, Math.floor(stepIndex) + 1 + (lines.length - 1 - i))
    }
    if (!last) {
      last = {
        type: typeof step.type === 'string' ? step.type : '',
        status: typeof step.status === 'string' ? step.status : '',
        error: typeof step.error === 'string' ? oneLineSummary(step.error, 240) : ''
      }
    }
    if (step.type === 'USER_INPUT') {
      break
    }
    if (step.type !== 'PLANNER_RESPONSE') {
      continue
    }
    const calls = Array.isArray(step.tool_calls) ? step.tool_calls : []
    if (calls.some((c) => isRecord(c) && c.name === 'swarm_wait')) {
      break
    }
    const label = lastLabeledToolCall(calls)
    const heading = thinkingHeadingOf(step.thinking)
    if (label) {
      activity = label
      activityKind = 'tool'
      break
    }
    if (heading) {
      activity = heading
      activityKind = 'thinking'
      break
    }
  }

  const ended = isTranscriptTurnEnded(lines)
  const reply = finalReplyText(lines)
  const replied = reply !== null
  const replyAsk = replied ? extractReplyQuestion(reply) : ''
  const rawBg = ended && !replyAsk ? extractRunningBackgroundCommands(lines) : []
  const bgCommands = applyUndeliveredStopsToBackgroundCommands(rawBg, undeliveredStops)
  const approval = detectPendingApproval(lines)
  const newestBg = bgCommands.at(-1)
  return {
    steps,
    activity: newestBg ? newestBg[1] : activity,
    activityKind: newestBg ? 'tool' : activityKind,
    last,
    idle: newestBg ? false : ended,
    background: Boolean(newestBg),
    replied,
    replyAsk,
    approvalPending: approval.pending,
    approvalDetail: approval.detail,
    mtime,
    bgCommands
  }
}
