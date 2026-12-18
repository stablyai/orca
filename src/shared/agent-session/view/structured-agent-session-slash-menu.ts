import { getTextDrivenNativeChatCommands } from '../../native-chat/input/commands/native-chat-agent-profiles'
import type { AgentType } from '../../agent-status/contracts/agent-status-types'
import {
  sessionSlashCommandSuggestions,
  type SlashCommandSuggestion
} from '../../native-chat/input/commands/native-chat-slash-commands'
import type { AgentSessionConversationCommand } from '../conversation-context/agent-session-conversation-command'
import type { AgentSessionSlashCommand } from '../agent-session-wire'

const COMPACT_INSTRUCTIONS_HINT = '[instructions]'

/** Structured chats where `/new` aliases host `clear` rather than being parsed by the agent runtime. */
export const NEW_COMMAND_AGENTS: ReadonlySet<AgentType> = new Set(['codex', 'antigravity'])

export const CONVERSATION_COMMANDS: readonly SlashCommandSuggestion[] = [
  { name: 'clear', description: 'Clear conversation context' },
  { name: 'compact', description: 'Compact conversation context' }
]

const STRUCTURED_AGENT_SESSION_NEW_COMMAND: SlashCommandSuggestion = {
  name: 'new',
  description: 'Start a new chat',
  orcaOwned: true
}

/** Orca's MCP panel, offered where the host manages this agent's servers. */
export const STRUCTURED_AGENT_SESSION_MCP_COMMAND: SlashCommandSuggestion = {
  name: 'mcp',
  description: 'Manage MCP servers',
  orcaOwned: true
}

/** Orca's Remote Control switch for a Claude chat; Claude's own command refuses there. */
export const STRUCTURED_AGENT_SESSION_REMOTE_CONTROL_COMMAND: SlashCommandSuggestion = {
  name: 'remote-control',
  description: 'Connect or disconnect Remote Control',
  orcaOwned: true
}

/** Claude's own short name for /remote-control, listed so typing /rc picks it, not a fuzzy match. */
export const STRUCTURED_AGENT_SESSION_REMOTE_CONTROL_ALIAS_COMMAND: SlashCommandSuggestion = {
  name: 'rc',
  description: 'Short for /remote-control',
  orcaOwned: true
}

/** Session options remain available on hosts predating conversation commands. */
export const STRUCTURED_AGENT_SESSION_SLASH_COMMANDS: readonly SlashCommandSuggestion[] = [
  { name: 'model', description: 'Choose the model' },
  { name: 'effort', description: 'Choose reasoning effort' }
]

/** Fallback menu combines host-owned and agent text-driven commands when no catalog is reported. */
export function structuredSlashCommands(
  commands: readonly AgentSessionConversationCommand[] = [],
  agent?: AgentType | null,
  compactInstructions = false
): readonly SlashCommandSuggestion[] {
  const hostOwned = [
    ...STRUCTURED_AGENT_SESSION_SLASH_COMMANDS,
    ...CONVERSATION_COMMANDS.filter((entry) =>
      commands.includes(entry.name as AgentSessionConversationCommand)
    ).map((entry) =>
      entry.name === 'compact' && compactInstructions
        ? { ...entry, argumentHint: COMPACT_INSTRUCTIONS_HINT }
        : entry
    )
  ]
  // No reported catalog must not hide agent-handled commands such as Codex /goal.
  return [
    ...hostOwned,
    ...getTextDrivenNativeChatCommands(agent).filter(
      (entry) => !hostOwned.some((offered) => offered.name === entry.name)
    )
  ]
}

/** Host commands remain first; reported catalogs add other names. */
export function structuredSessionSlashCommands(
  agent: AgentType,
  conversationCommands: readonly AgentSessionConversationCommand[] | undefined,
  reported: readonly AgentSessionSlashCommand[] | undefined,
  {
    compactInstructions,
    interactionModeSupported = false,
    mcpPanel = false,
    remoteControl = false,
    menuAgent = agent
  }: {
    compactInstructions?: boolean
    interactionModeSupported?: boolean
    mcpPanel?: boolean
    remoteControl?: boolean
    /** The agent the next send runs on; differs from `agent` while a switch is pending. */
    menuAgent?: AgentType
  } = {}
): readonly SlashCommandSuggestion[] {
  const modeCommands: SlashCommandSuggestion[] = interactionModeSupported
    ? [
        { name: 'plan', description: 'Switch to Plan mode', orcaOwned: true },
        ...(agent === 'codex'
          ? [{ name: 'default', description: 'Switch to Build mode', orcaOwned: true as const }]
          : [])
      ]
    : []
  const newCommands: SlashCommandSuggestion[] =
    NEW_COMMAND_AGENTS.has(agent) && conversationCommands?.includes('clear') === true
      ? [STRUCTURED_AGENT_SESSION_NEW_COMMAND]
      : []
  const orcaOwned = [
    ...modeCommands,
    ...(mcpPanel ? [STRUCTURED_AGENT_SESSION_MCP_COMMAND] : []),
    ...newCommands,
    ...(agent === 'claude' && remoteControl
      ? [
          STRUCTURED_AGENT_SESSION_REMOTE_CONTROL_COMMAND,
          STRUCTURED_AGENT_SESSION_REMOTE_CONTROL_ALIAS_COMMAND
        ]
      : [])
  ]
  const hostOwned = [
    ...orcaOwned,
    ...structuredSlashCommands(conversationCommands, menuAgent, compactInstructions).filter(
      ({ name }) => !orcaOwned.some((entry) => entry.name === name)
    )
  ]
  if (reported === undefined) {
    return hostOwned
  }
  const offered = new Set(hostOwned.map(({ name }) => name))
  return [
    ...hostOwned,
    ...sessionSlashCommandSuggestions(menuAgent, reported).filter(({ name }) => !offered.has(name))
  ]
}
