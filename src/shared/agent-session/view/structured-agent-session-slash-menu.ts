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
  { name: 'compact', description: 'Compact conversation context' },
  { name: 'clear', description: 'Clear conversation context' }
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

/** Session options remain available on hosts predating conversation commands. */
export const STRUCTURED_AGENT_SESSION_SLASH_COMMANDS: readonly SlashCommandSuggestion[] = [
  { name: 'model', description: 'Choose the model' },
  { name: 'effort', description: 'Choose reasoning effort' }
]

function conversationSlashCommands(
  commands: readonly AgentSessionConversationCommand[] = [],
  compactInstructions = false
): readonly SlashCommandSuggestion[] {
  return CONVERSATION_COMMANDS.filter((entry) =>
    commands.includes(entry.name as AgentSessionConversationCommand)
  ).map((entry) =>
    entry.name === 'compact' && compactInstructions
      ? { ...entry, argumentHint: COMPACT_INSTRUCTIONS_HINT }
      : entry
  )
}

/** Fallback menu combines host-owned and agent text-driven commands when no catalog is reported. */
export function structuredSlashCommands(
  commands: readonly AgentSessionConversationCommand[] = [],
  agent?: AgentType | null,
  compactInstructions = false
): readonly SlashCommandSuggestion[] {
  const highPriority = [
    ...conversationSlashCommands(commands, compactInstructions),
    ...getTextDrivenNativeChatCommands(agent)
  ]
  const seen = new Set(highPriority.map((entry) => entry.name))
  // No reported catalog must not hide agent-handled commands such as Codex /goal.
  return [
    ...highPriority,
    ...STRUCTURED_AGENT_SESSION_SLASH_COMMANDS.filter((entry) => !seen.has(entry.name))
  ]
}

/** High-frequency session commands remain first; reported catalogs follow; picker-duplicated switches sit last. */
export function structuredSessionSlashCommands(
  agent: AgentType,
  conversationCommands: readonly AgentSessionConversationCommand[] | undefined,
  reported: readonly AgentSessionSlashCommand[] | undefined,
  compactInstructions?: boolean,
  interactionModeSupported = false,
  mcpPanel = false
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
  const highPriority = [
    ...conversationSlashCommands(conversationCommands, compactInstructions),
    ...newCommands,
    ...getTextDrivenNativeChatCommands(agent)
  ]
  const highNames = new Set(highPriority.map(({ name }) => name))
  const lowPriority = [
    ...modeCommands,
    ...(mcpPanel ? [STRUCTURED_AGENT_SESSION_MCP_COMMAND] : []),
    ...STRUCTURED_AGENT_SESSION_SLASH_COMMANDS
  ].filter(({ name }) => !highNames.has(name))
  const hostOwned = [...highPriority, ...lowPriority]
  if (reported === undefined) {
    return hostOwned
  }
  const offered = new Set(hostOwned.map(({ name }) => name))
  return [
    ...highPriority,
    ...sessionSlashCommandSuggestions(agent, reported).filter(({ name }) => !offered.has(name)),
    ...lowPriority
  ]
}
