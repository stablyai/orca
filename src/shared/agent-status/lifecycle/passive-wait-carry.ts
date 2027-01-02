import type { AgentStatusEntry, ParsedAgentStatusPayload } from '../contracts/agent-status-types'

type WaitRow = Pick<AgentStatusEntry, 'restoredUnconfirmed'> &
  Pick<
    ParsedAgentStatusPayload,
    'state' | 'prompt' | 'agentType' | 'mainAgent' | 'passiveWaitReason'
  >
type Repaint = Omit<WaitRow, 'restoredUnconfirmed'> &
  Pick<ParsedAgentStatusPayload, 'toolName' | 'toolInput' | 'interactivePrompt'>

/** Keep a confirmed wait when terminal bytes only restate its row; any sign of a new turn drops it. */
export function carryPassiveWaitReason(
  row: WaitRow | undefined,
  repaint: Repaint
): ParsedAgentStatusPayload['passiveWaitReason'] {
  const restatesRow =
    row?.mainAgent?.state === 'done' &&
    row.restoredUnconfirmed !== true &&
    repaint.mainAgent === undefined &&
    repaint.state === row.state &&
    (!repaint.agentType ||
      repaint.agentType === 'unknown' ||
      repaint.agentType === row.agentType) &&
    (!repaint.prompt || repaint.prompt === row.prompt) &&
    !repaint.toolName &&
    !repaint.toolInput &&
    !repaint.interactivePrompt
  return repaint.passiveWaitReason ?? (restatesRow ? row.passiveWaitReason : undefined)
}
