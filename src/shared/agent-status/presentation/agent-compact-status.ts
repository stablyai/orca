import { agentShownMessage } from './agent-shown-message'
import {
  AGENT_SESSION_TURN_RETRY_KINDS,
  type AgentSessionTurnRetryKind
} from '../../agent-session/agent-session-turn-activity-wire'
import type { AgentStatusEntry } from '../contracts/agent-status-types'
import { agentStopDisplayStatus } from '../lifecycle/agent-stop-display-status'
import {
  programStatusAttentionLine,
  type ProgramStatusPresentation
} from '../../program-status/presentation'
import { userAttentionLine } from '../../program-status/user-attention'
import { agentNoUpdateLabel, type AgentRowState } from './agent-row-decay-state'
import { formatAgentToolPreview } from './agent-row-tool-preview'
import { agentVerdictStatusLine } from './agent-verdict-status-line'

type CompactAgentStatusEntry = Parameters<typeof agentVerdictStatusLine>[0] &
  Parameters<typeof formatAgentToolPreview>[0] &
  Pick<AgentStatusEntry, 'updatedAt'> &
  Partial<Pick<AgentStatusEntry, 'evidenceObservedAt' | 'mainAgent' | 'workingMode'>>

/** What the agent itself reported, as every compact row reads it (a sidebar card's, a bot row's on
 *  either app); null when it has said nothing yet. */
export function compactAgentStatusLine(args: {
  entry: CompactAgentStatusEntry
  state: AgentRowState
  presentation: ProgramStatusPresentation
  now: number
  /** Without `noUpdate` the silence line reads in English, as mobile shows it. */
  labels: {
    stopping: string
    monitoring: string
    /** Only bot rows say a provider retry; the others keep their last line. */
    retrying?: (kind: AgentSessionTurnRetryKind) => string
    noUpdate?: typeof agentNoUpdateLabel
  }
  lastAssistantMessage?: string
}): string | null {
  const { entry, state, presentation } = args
  // Program-reported blocks need user attention before other row details.
  if (presentation.attention) {
    return programStatusAttentionLine(presentation.attention)
  }
  if (presentation.userAttention) {
    return userAttentionLine(presentation.userAttention)
  }
  const verdictLine = agentVerdictStatusLine(entry)
  if (verdictLine) {
    return verdictLine
  }
  // Silence proves only time without updates; do not infer what the pane is doing.
  if (state === 'unverifiable') {
    return (args.labels.noUpdate ?? agentNoUpdateLabel)(entry, args.now)
  }
  const stopping = agentStopDisplayStatus({
    working: state === 'working',
    hostStopping: entry.mainAgent?.stopping === true
  })
  if (stopping === 'stopping') {
    return args.labels.stopping
  }
  // A newer host can name a kind this build has no words for.
  const retrying = AGENT_SESSION_TURN_RETRY_KINDS.find((kind) => kind === entry.mainAgent?.retrying)
  if (state === 'working' && retrying && args.labels.retrying) {
    return args.labels.retrying(retrying)
  }
  // Why: the lead turn is over in monitoring, so its last tool line is stale; name the state instead.
  if (state === 'working' && entry.workingMode === 'monitoring') {
    return args.labels.monitoring
  }
  const toolPreview = formatAgentToolPreview(entry, state)
  if (toolPreview) {
    return toolPreview
  }
  if (presentation.message) {
    return presentation.message
  }
  return (args.lastAssistantMessage ?? agentShownMessage(entry.lastAssistantMessage).trim()) || null
}
