import type { AgentType } from '../../agent-status/contracts/agent-status-types'
import type { SessionOptionDescriptor } from '../../native-chat/input/native-chat-session-options'
import {
  isStructuredAgentSessionHostCommand,
  type StructuredAgentSessionComposerOptions
} from './structured-agent-session-composer'

// Antigravity omits ACP input hints for built-ins that expect a prompt (#78695).
const ANTIGRAVITY_PROMPT_COMMANDS: ReadonlySet<string> = new Set([
  'swarm',
  'teamwork',
  'grill-me',
  'boost'
])

/** Structured picker Enter dispatches host actions and argument-free commands; hinted commands and Antigravity prompt built-ins complete (#78695). */
export function shouldDispatchStructuredPickerCommand(args: {
  commandName: string
  argumentHint?: string
  hostSetsGoals: boolean
  agent: AgentType | undefined
  menuAgent?: AgentType
  snapshot: readonly SessionOptionDescriptor[]
  opensMcpPanel?: boolean
  ownership?: Pick<
    StructuredAgentSessionComposerOptions,
    'conversationCommands' | 'sessionCommands'
  >
}): boolean {
  if (
    isStructuredAgentSessionHostCommand(
      `/${args.commandName}`,
      args.hostSetsGoals,
      args.agent,
      args.snapshot,
      args.opensMcpPanel,
      args.ownership
    )
  ) {
    return true
  }
  if (args.argumentHint?.trim()) {
    return false
  }
  const commandAgent = args.menuAgent ?? args.agent
  return !(
    commandAgent === 'antigravity' &&
    ANTIGRAVITY_PROMPT_COMMANDS.has(args.commandName.toLowerCase())
  )
}
