import { agentSessionInteractionCommand } from '../options/permissions/agent-session-interaction-mode'
import type { StructuredAgentSessionOptionWriteOptions } from '../options/reconciliation/structured-agent-session-options-write-owner'
import { withoutClaudeVendor } from '../options/model-catalog/model-id-label'
import type { AgentType } from '../../agent-status/contracts/agent-status-types'
import type {
  SessionOptionDescriptor,
  SessionOptionValue
} from '../../native-chat/input/native-chat-session-options'
import type { SlashCommandSuggestion } from '../../native-chat/input/commands/native-chat-slash-commands'
import {
  CONVERSATION_COMMANDS,
  NEW_COMMAND_AGENTS,
  STRUCTURED_AGENT_SESSION_SLASH_COMMANDS
} from './structured-agent-session-slash-menu'
import type { AgentSessionConversationCommand } from '../conversation-context/agent-session-conversation-command'
import type { AgentSessionThreadGoalChange } from '../thread-goals/agent-session-thread-goal-wire'
import type { AgentSessionSlashCommand } from '../agent-session-wire'
import {
  structuredComposerFailure,
  type StructuredComposerFailureCode,
  type StructuredComposerFailureParams
} from '../failures/structured-agent-session-composer-failure'

export type StructuredAgentSessionComposerOptions = {
  agent?: AgentType
  snapshot: readonly SessionOptionDescriptor[]
  invokeAction: (id: string) => Promise<boolean>
  setOption: (
    id: string,
    value: SessionOptionValue,
    options?: StructuredAgentSessionOptionWriteOptions
  ) => Promise<boolean>
  /** What the running session reported for its `/` menu; undefined until read or on an older host. */
  sessionCommands?: readonly AgentSessionSlashCommand[]
  conversationCommands?: readonly AgentSessionConversationCommand[]
  /** Text after `/compact` reaches the agent; without this it is refused, never dropped. */
  compactInstructions?: boolean
  runConversationCommand?: (
    command: AgentSessionConversationCommand,
    instructions?: string,
    onSent?: () => void
  ) => Promise<Omit<StructuredAgentSessionCommandOutcome, 'handled'>>
  /** Without host goal support, /goal remains agent-handled text. */
  changeThreadGoal?: (change: AgentSessionThreadGoalChange) => Promise<boolean>
  /** Without it, /mcp remains agent-handled text. */
  openMcpPanel?: () => void
  /** Without it, /swarm board remains agent-handled text. */
  openSwarmBoard?: () => void
}

/** Visible condition holding a refusal: agent/prompt/background work, an in-flight send or a Retry card. */
export type StructuredAgentSessionCommandRefusalCause =
  | 'working'
  | 'prompt'
  | 'background'
  | 'sending'
  | 'retry'

export type StructuredAgentSessionCommandOutcome = {
  handled: boolean
  accepted: boolean
  error: string | null
  /** Set on refusals this module words, so a client can translate `error`. */
  errorCode?: StructuredComposerFailureCode
  errorParams?: StructuredComposerFailureParams
  /** Show refusal only while this condition holds. */
  refusedWhile?: StructuredAgentSessionCommandRefusalCause
}

function commandParts(text: string, agent?: AgentType) {
  if (!text.startsWith('/')) {
    return null
  }
  const match = /^\/([^\s]+)(?:\s+([\s\S]*))?$/.exec(text.trimEnd())
  if (!match) {
    return null
  }
  const typed = match[1]!.toLowerCase()
  // Agents in NEW_COMMAND_AGENTS do not parse /new, so resolve it to the host clear command.
  const name = agent && NEW_COMMAND_AGENTS.has(agent) && typed === 'new' ? 'clear' : typed
  const argument = match[2]?.trim() ?? ''
  // Other commands take one line; a longer message that starts with their name is for the agent.
  return /[\n\r\u2028\u2029]/.test(argument) &&
    !CONVERSATION_COMMANDS.some((entry) => entry.name === name)
    ? null
    : { name, typed, argument }
}

/** A typed `/compact` the agent advertised and the reporting host does not run: prompt text, not a host action. */
function isAgentOwnedCompact(
  typed: string,
  ownership:
    | Pick<StructuredAgentSessionComposerOptions, 'conversationCommands' | 'sessionCommands'>
    | undefined
): boolean {
  // Until the host reports its conversation commands, ownership is unknown and nothing passes through.
  if (typed !== 'compact' || !ownership?.conversationCommands) {
    return false
  }
  return (
    !ownership.conversationCommands.includes(typed) &&
    ownership.sessionCommands?.some((entry) => entry.name.toLowerCase() === typed) === true
  )
}

function structuredRecognizedCommands(): readonly SlashCommandSuggestion[] {
  return [...STRUCTURED_AGENT_SESSION_SLASH_COMMANDS, ...CONVERSATION_COMMANDS]
}

/** Whether the chat host, rather than the agent, owns this command. Callers also
 *  use it to refuse attachments: a host command sends no message, so attachments
 *  would be silently dropped, whereas a pass-through command is a real send. */
export function isStructuredAgentSessionComposerCommand(
  text: string,
  agent: AgentType | undefined,
  snapshot: readonly SessionOptionDescriptor[]
): boolean {
  const command = commandParts(text, agent)
  return Boolean(
    (command && structuredRecognizedCommands().some((entry) => entry.name === command.name)) ||
    (agentSessionInteractionCommand(agent ?? '', text) !== null &&
      snapshot.some((entry) => entry.id === 'interactionMode'))
  )
}

/** `/swarm board` opens Orca's live Swarm Board locally; `/swarm <task>` dispatches as a prompt. */
export function isStructuredAgentSessionSwarmBoardCommand(text: string): boolean {
  const command = commandParts(text)
  return command?.name === 'swarm' && command.argument.toLowerCase() === 'board'
}

/** Host actions send no message; /goal, /mcp and /swarm board are actions only where the host offers them. */
export function isStructuredAgentSessionHostCommand(
  text: string,
  hostSetsGoals: boolean,
  agent: AgentType | undefined,
  snapshot: readonly SessionOptionDescriptor[],
  opensMcpPanel = false,
  ownership?: Pick<
    StructuredAgentSessionComposerOptions,
    'conversationCommands' | 'sessionCommands'
  >,
  opensSwarmBoard = false
): boolean {
  const command = commandParts(text, agent)
  if (command && isAgentOwnedCompact(command.typed, ownership)) {
    return false
  }
  return (
    isStructuredAgentSessionComposerCommand(text, agent, snapshot) ||
    (hostSetsGoals && isStructuredAgentSessionGoalCommand(text)) ||
    (opensMcpPanel && commandParts(text)?.name === 'mcp') ||
    (opensSwarmBoard && isStructuredAgentSessionSwarmBoardCommand(text))
  )
}

export function prepareStructuredAgentSessionComposerCommand(
  agent: AgentType,
  _reported?: readonly AgentSessionSlashCommand[]
): (text: string) => boolean {
  const names = new Set(structuredRecognizedCommands().map((entry) => entry.name))
  return (text) => {
    const command = commandParts(text, agent)
    return command !== null && names.has(command.name)
  }
}

/** `/clear`, `/compact` or `/new` alone: a conversation command with nothing after it, for any agent. */
export function isLoneStructuredAgentSessionConversationCommand(text: string): boolean {
  const command = commandParts(text.trim())
  return (
    command?.argument === '' &&
    (command.name === 'new' || CONVERSATION_COMMANDS.some((entry) => entry.name === command.name))
  )
}

/** `/goal …`, which the host answers only where it can set this session's goal. */
export function isStructuredAgentSessionGoalCommand(text: string): boolean {
  return commandParts(text)?.name === 'goal'
}

const GOAL_CONTROLS: ReadonlyMap<string, AgentSessionThreadGoalChange> = new Map([
  ['pause', { kind: 'status', status: 'paused' }],
  ['resume', { kind: 'status', status: 'active' }],
  ['clear', { kind: 'clear' }]
])

/** `/goal pause|resume|clear` controls the current goal; any other text is a new objective. */
export function structuredAgentSessionGoalChange(argument: string): AgentSessionThreadGoalChange {
  return GOAL_CONTROLS.get(argument.toLowerCase()) ?? { kind: 'set', objective: argument }
}

/** `/clear`, `/compact` and goal changes that start work change the conversation; pausing or clearing a goal does not. */
export function structuredAgentSessionCommandChangesConversation(
  text: string,
  agent: AgentType | undefined
): boolean {
  const command = commandParts(text, agent)
  if (command?.name === 'goal') {
    const change = command.argument ? structuredAgentSessionGoalChange(command.argument) : null
    return change?.kind === 'set' || (change?.kind === 'status' && change.status === 'active')
  }
  return command?.name === 'clear' || command?.name === 'compact'
}

/** `/goal` with nothing after it: an entrance to goal mode, not an objective. */
export function isBareStructuredAgentSessionGoalCommand(text: string): boolean {
  const command = commandParts(text)
  return command?.name === 'goal' && command.argument === ''
}

/** `/compact` with nothing after it, the composer's own compaction rather than agent text. */
export function isBareStructuredAgentSessionCompactCommand(text: string): boolean {
  const command = commandParts(text)
  return command?.name === 'compact' && command.argument === ''
}

/** `/clear` (or `/new` where it aliases host `clear`) with nothing after it. */
export function isBareStructuredAgentSessionClearCommand(text: string, agent?: AgentType): boolean {
  const command = commandParts(text, agent)
  return command?.name === 'clear' && command.argument === ''
}

function unavailable(name: string): StructuredAgentSessionCommandOutcome {
  return {
    handled: true,
    accepted: true,
    ...structuredComposerFailure('commandUnavailable', { name })
  }
}

export async function dispatchStructuredAgentSessionComposerCommand(
  text: string,
  controller: StructuredAgentSessionComposerOptions,
  /** A conversation command left for the host, so the composer can release its draft. */
  onSent?: () => void,
  options?: StructuredAgentSessionOptionWriteOptions
): Promise<StructuredAgentSessionCommandOutcome> {
  const interaction = agentSessionInteractionCommand(controller.agent ?? '', text)
  if (interaction !== null && controller.snapshot.some((entry) => entry.id === 'interactionMode')) {
    return {
      handled: true,
      accepted: await (options
        ? controller.setOption('interactionMode', interaction, options)
        : controller.setOption('interactionMode', interaction)),
      error: null
    }
  }
  const command = commandParts(text, controller.agent)
  if (command?.name === 'mcp' && controller.openMcpPanel) {
    controller.openMcpPanel()
    return { handled: true, accepted: true, error: null }
  }
  if (controller.openSwarmBoard && isStructuredAgentSessionSwarmBoardCommand(text)) {
    controller.openSwarmBoard()
    return { handled: true, accepted: true, error: null }
  }
  if (command?.name === 'goal' && controller.changeThreadGoal) {
    if (!command.argument) {
      return {
        handled: true,
        accepted: false,
        ...structuredComposerFailure('goalObjectiveMissing')
      }
    }
    // A refusal reaches the user through the session's own error surface.
    return {
      handled: true,
      accepted: await controller.changeThreadGoal(
        structuredAgentSessionGoalChange(command.argument)
      ),
      error: null
    }
  }
  if (
    !command ||
    !isStructuredAgentSessionComposerCommand(text, controller.agent, controller.snapshot)
  ) {
    return { handled: false, accepted: false, error: null }
  }
  if (command.name === 'clear' || command.name === 'compact') {
    if (isAgentOwnedCompact(command.typed, controller)) {
      return { handled: false, accepted: false, error: null }
    }
    if (command.argument && !(command.name === 'compact' && controller.compactInstructions)) {
      return {
        handled: true,
        accepted: false,
        ...structuredComposerFailure('commandTakesNoArguments', { name: command.typed })
      }
    }
    if (
      !controller.conversationCommands?.includes(command.name) ||
      !controller.runConversationCommand
    ) {
      return {
        handled: true,
        accepted: false,
        ...structuredComposerFailure('commandUnsupportedByHost', { name: command.typed })
      }
    }
    return {
      handled: true,
      ...(await (command.argument
        ? controller.runConversationCommand(command.name, command.argument, onSent)
        : controller.runConversationCommand(command.name, undefined, onSent)))
    }
  }
  if (command.name !== 'model' && command.name !== 'effort') {
    return unavailable(command.name)
  }
  const descriptor = controller.snapshot.find((entry) => entry.id === command.name)
  if (!command.argument) {
    const opened = await controller.invokeAction(command.name)
    return {
      handled: true,
      accepted: opened,
      ...(opened
        ? { error: null }
        : structuredComposerFailure(
            command.name === 'model' ? 'modelPickerFailed' : 'effortPickerFailed'
          ))
    }
  }
  const normalized = command.argument.toLowerCase()
  // Claude rows read `Opus 5.5`; still accept the official `Claude Opus 5.5`.
  const unvendored = controller.agent === 'claude' ? withoutClaudeVendor(normalized) : normalized
  const choice =
    descriptor?.kind.type === 'select'
      ? descriptor.kind.choices.find(
          (entry) =>
            entry.value.toLowerCase() === normalized ||
            [normalized, unvendored].includes(entry.label.toLowerCase())
        )
      : undefined
  const value = choice?.value ?? command.argument
  const applied = await controller.setOption(command.name, value)
  return {
    handled: true,
    accepted: applied,
    ...(applied
      ? { error: null }
      : structuredComposerFailure(
          command.name === 'model' ? 'modelApplyFailed' : 'effortApplyFailed',
          { value: choice?.label ?? String(value) }
        ))
  }
}
