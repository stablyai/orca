import type { AgentType } from '../../agent-status/contracts/agent-status-types'
import type { SessionOptionDescriptor } from '../../native-chat/input/native-chat-session-options'
import {
  isStructuredAgentSessionHostCommand,
  type StructuredAgentSessionComposerOptions
} from './structured-agent-session-composer'

/** Structured picker Enter runs only bare host actions; agent commands like /swarm complete so the user can type a prompt (#78695). */
export function shouldDispatchStructuredPickerCommand(args: {
  commandName: string
  draftText: string
  hostSetsGoals: boolean
  agent: AgentType | undefined
  snapshot: readonly SessionOptionDescriptor[]
  opensMcpPanel?: boolean
  ownership?: Pick<
    StructuredAgentSessionComposerOptions,
    'conversationCommands' | 'sessionCommands'
  >
}): boolean {
  if (/\s/.test(args.draftText.trim())) {
    return false
  }
  return isStructuredAgentSessionHostCommand(
    `/${args.commandName}`,
    args.hostSetsGoals,
    args.agent,
    args.snapshot,
    args.opensMcpPanel,
    args.ownership
  )
}
