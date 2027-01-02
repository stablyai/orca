import { readAgentJournalTurn } from '../../../agent-session/lifecycle/records/agent-session-turn-record'
import type { AgentJournalRenderItem } from '../../../agent-session/journal/agent-session-journal-types'
import type {
  AgentSessionTurnActivity,
  AgentSessionTurnRetryActivity
} from '../../../agent-session/agent-session-wire'
import type { StructuredAgentHostClock } from '../../../agent-session/view/live-read/structured-agent-session-reducer'
import { isStructuredAgentSessionThinking } from '../../../agent-session/view/structured-agent-session-live-turn'
import { codexActivityStands } from '../../tools/native-chat-live-step'
import { formatNativeChatRetryLabel } from './native-chat-retry-status'
import { isRootAgentJournalItem } from '../../../agent-session/journal/agent-session-journal-producer'
import { normalizePromptField } from '../../../agent-status/contracts/agent-status-field-normalization'
import {
  describeActiveToolCall,
  formatActiveToolLabel
} from '../../tools/native-chat-tool-activity'

export type NativeChatTurnActivity = {
  kind: 'description'
  text: string
  retry?: AgentSessionTurnRetryActivity
}

const HOST_CLOCK_SKEW_THRESHOLD_MS = 1_000

/** Correct remote host wall-clock skew without introducing sub-second transport jitter. */
function retryInClientClock(
  retry: AgentSessionTurnRetryActivity,
  hostClock: StructuredAgentHostClock | null | undefined
): AgentSessionTurnRetryActivity {
  if (retry.retryAt === undefined || !hostClock) {
    return retry
  }
  const offsetMs = hostClock.receivedAt - hostClock.hostNow
  if (Math.abs(offsetMs) < HOST_CLOCK_SKEW_THRESHOLD_MS) {
    return retry
  }
  return { ...retry, retryAt: retry.retryAt + offsetMs }
}

function activityLine(text: string): string | null {
  let end = text.length
  while (end > 0) {
    const start = text.lastIndexOf('\n', end - 1) + 1
    const latest = text.slice(start, end).trim()
    if (latest) {
      return normalizePromptField(latest) || null
    }
    if (start === 0) {
      break
    }
    end = start - 1
  }
  return null
}

function recentToolActivityLabels(items: readonly AgentJournalRenderItem[]): Set<string> {
  const labels = new Set<string>()
  let foundRunning = false
  let foundSettled = false
  for (let index = items.length - 1; index >= 0 && (!foundRunning || !foundSettled); index -= 1) {
    const body = items[index]?.body
    if (body?.kind !== 'tool-call') {
      continue
    }
    const isRunning = body.state === 'running'
    if ((isRunning && foundRunning) || (!isRunning && foundSettled)) {
      continue
    }
    const descriptor = describeActiveToolCall({
      type: 'tool-call',
      name: body.name,
      input: body.input,
      state: body.state
    })
    const candidates = [
      formatActiveToolLabel(descriptor),
      descriptor.preview,
      descriptor.preview ? `${descriptor.toolName} ${descriptor.preview}` : descriptor.toolName
    ]
    for (const candidate of candidates) {
      const label = activityLine(candidate)?.toLowerCase()
      if (label) {
        labels.add(label)
      }
    }
    foundRunning ||= isRunning
    foundSettled ||= !isRunning
  }
  return labels
}

function repeatsRecentToolLabel(text: string, labels: ReadonlySet<string>): boolean {
  const normalized = text.toLowerCase()
  for (const label of labels) {
    if (
      normalized === label ||
      normalized.startsWith(`${label} `) ||
      normalized.endsWith(` ${label}`) ||
      normalized.includes(` ${label} `)
    ) {
      return true
    }
  }
  return false
}

/** The live provider activity for this turn; callers provide the broad fallback.
 *  Journal rows are history, not the present, so none of them ever becomes this line. */
export function selectStructuredAgentTurnActivity(
  state: Parameters<typeof isStructuredAgentSessionThinking>[0],
  agent: string | null | undefined,
  turnId: string | null,
  providerActivity?: AgentSessionTurnActivity | null,
  hostClock?: StructuredAgentHostClock | null
): NativeChatTurnActivity | null {
  if (!turnId || providerActivity?.turnId !== turnId) {
    return null
  }
  const thinking = () => isStructuredAgentSessionThinking(state)
  if (agent === 'codex' && !codexActivityStands(providerActivity, thinking)) {
    return null
  }
  if (providerActivity.retry) {
    const retry = retryInClientClock(providerActivity.retry, hostClock)
    return {
      kind: 'description',
      text: activityLine(providerActivity.text) ?? formatNativeChatRetryLabel(retry),
      retry
    }
  }
  const text = activityLine(providerActivity.text)
  if (!text) {
    return null
  }
  const { items } = state
  const turnStartIndex = items.findLastIndex((item) => {
    const turn = readAgentJournalTurn(item.body)
    return turn?.turnId === turnId && turn.state === 'running'
  })
  // Root-scoped: a subagent's tool label must not suppress the parent's own line.
  const turnItems = items.slice(Math.max(0, turnStartIndex)).filter(isRootAgentJournalItem)
  return repeatsRecentToolLabel(text, recentToolActivityLabels(turnItems))
    ? null
    : { kind: 'description', text }
}
