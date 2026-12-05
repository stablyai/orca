// Which agents a bot can run on a host, and whether each can start; the desktop's New bot and the
// host's own answer to a phone read it the same way.
import {
  agentMenuRowReady,
  agentMenuRowSupportsChat,
  type ChatUnavailableReason,
  type NewTabAgentMenuRow
} from '../agent-launch/picker/agent-launch-picker-rows'
import {
  BOT_AGENTS,
  BOT_NATIVE_CHAT_AGENTS,
  BOT_NEW_AGENT_PRIORITY,
  isBotNativeChatAgent,
  type Bot,
  type BotAgent,
  type BotHomeMode
} from '../bot-types'
import {
  resolveDefaultBotAgentSetupWithChoices,
  type BotDefaultAgentSettings,
  type DefaultBotAgentSetup
} from './bot-default-agent-setup'

export {
  resolveBotAgentLaunchDefaults,
  resolveConfiguredBotHomeMode,
  type BotDefaultAgentSettings,
  type DefaultBotAgentSetup
} from './bot-default-agent-setup'

/** What these choices read of a host's agent menu; `detectedIds` is null when the check failed. */
export type BotAgentMenuModel =
  | { state: 'loading' }
  | {
      state: 'settled'
      rows: readonly NewTabAgentMenuRow[]
      detection: { detectedIds: readonly string[] | null }
    }

export type BotNewChatAgent = {
  agent: BotAgent
  /** Absent while it can start, or while the menu has not settled what this host offers. */
  unavailable?: ChatUnavailableReason
}

/** Whether `agent`'s structured chat can start here, as its agent row says. */
function botAgentOnHost(
  agent: BotAgent,
  model: Extract<BotAgentMenuModel, { state: 'settled' }>
): BotNewChatAgent {
  if (!isBotNativeChatAgent(agent)) {
    return { agent, unavailable: 'not-on-host' }
  }
  const own = model.rows.filter((entry) => entry.agent === agent)
  if (own.length === 0) {
    return {
      agent,
      unavailable: model.detection.detectedIds === null ? 'check-failed' : 'not-installed'
    }
  }
  const unavailable = own.find((entry) => entry.kind === 'chat-unavailable')
  if (unavailable) {
    return { agent, unavailable: unavailable.reason }
  }
  return own.some(agentMenuRowSupportsChat) ? { agent } : { agent, unavailable: 'not-on-host' }
}

function botAgentEnabledOnHost(agent: BotAgent, rows: readonly NewTabAgentMenuRow[]): boolean {
  return rows.some((row) => row.agent === agent && !(row.kind === 'chat' && row.setup))
}

function botAgentSupportsUiOnHost(
  agent: BotAgent,
  model: Extract<BotAgentMenuModel, { state: 'settled' }>,
  installedOnly: boolean
): boolean {
  return (
    isBotNativeChatAgent(agent) &&
    model.rows.some(
      (row) =>
        row.agent === agent &&
        agentMenuRowSupportsChat(row) &&
        (!installedOnly || agentMenuRowReady(row))
    )
  )
}

function botAgentSupportsCliOnHost(
  agent: BotAgent,
  model: Extract<BotAgentMenuModel, { state: 'settled' }>,
  installedOnly: boolean
): boolean {
  const cliDetected = model.detection.detectedIds?.includes(agent) ?? false
  return model.rows.some(
    (row) =>
      row.agent === agent &&
      (row.kind === 'cli' ||
        row.kind === 'terminal' ||
        (!(row.kind === 'chat' && row.setup) && cliDetected)) &&
      (!installedOnly || agentMenuRowReady(row) || cliDetected)
  )
}

/** The bot's own agent first, then every other native-chat agent enabled here; each unavailable
 *  one says why, including CLI-only bot agents that cannot open structured side sessions. */
export function botNewChatAgents(
  bot: Pick<Bot, 'agent'>,
  model: BotAgentMenuModel
): BotNewChatAgent[] {
  if (model.state === 'loading') {
    return [
      isBotNativeChatAgent(bot.agent)
        ? { agent: bot.agent }
        : { agent: bot.agent, unavailable: 'not-on-host' }
    ]
  }
  const candidates: BotAgent[] = [
    bot.agent,
    ...BOT_NATIVE_CHAT_AGENTS.filter((agent) => agent !== bot.agent)
  ]
  const enabled = candidates
    .filter((agent) => botAgentEnabledOnHost(agent, model.rows))
    .map((agent) => botAgentOnHost(agent, model))
    .filter((entry) => entry.agent === bot.agent || entry.unavailable !== 'not-installed')
  return enabled.length > 0 ? enabled : [botAgentOnHost(bot.agent, model)]
}

/** The agents a bot can be set to here: matching `mode` (`cli`, `ui`, or either when omitted),
 *  and `current` always; empty while the menu is still learning the host. */
export function botAgentChoices(
  model: BotAgentMenuModel,
  current?: BotAgent,
  installedOnly = false,
  mode?: BotHomeMode
): BotAgent[] {
  if (model.state === 'loading') {
    return current ? [current] : []
  }
  return BOT_AGENTS.filter((agent) => {
    if (agent === current) {
      return true
    }
    if (mode === 'cli') {
      return botAgentSupportsCliOnHost(agent, model, installedOnly)
    }
    if (mode === 'ui') {
      return botAgentSupportsUiOnHost(agent, model, installedOnly)
    }
    return (
      botAgentSupportsUiOnHost(agent, model, installedOnly) ||
      botAgentSupportsCliOnHost(agent, model, installedOnly)
    )
  })
}

export function readyBotDefaultAgent(
  model: BotAgentMenuModel,
  defaultAgent: string | null | undefined,
  mode?: BotHomeMode
): BotAgent | undefined {
  return botAgentChoices(model, undefined, true, mode).find((agent) => agent === defaultAgent)
}

export function newBotAgent(
  choices: readonly BotAgent[],
  defaultAgent: string | null | undefined
): BotAgent | undefined {
  return (
    choices.find((agent) => agent === defaultAgent) ??
    BOT_NEW_AGENT_PRIORITY.find((agent) => choices.includes(agent))
  )
}

export function botAgentAvailability(
  agent: BotAgent,
  model: BotAgentMenuModel,
  choices: readonly BotAgent[],
  mode?: BotHomeMode
):
  | { kind: 'checking' }
  | { kind: 'ready' }
  | { kind: 'unavailable'; reason: ChatUnavailableReason | 'off' } {
  if (model.state === 'loading') {
    return { kind: 'checking' }
  }
  if (choices.includes(agent)) {
    return { kind: 'ready' }
  }
  const off =
    !model.rows.some((row) => row.agent === agent) &&
    (model.detection.detectedIds?.includes(agent) ?? false)
  if (off) {
    return { kind: 'unavailable', reason: 'off' }
  }
  if (mode === 'cli' || !isBotNativeChatAgent(agent)) {
    return {
      kind: 'unavailable',
      reason: model.detection.detectedIds === null ? 'check-failed' : 'not-installed'
    }
  }
  return {
    kind: 'unavailable',
    reason: botAgentOnHost(agent, model).unavailable ?? 'not-installed'
  }
}

export function botAgentsNotRunnable(
  model: BotAgentMenuModel,
  mode?: BotHomeMode
): Partial<Record<BotAgent, ChatUnavailableReason | 'off'>> {
  if (model.state === 'loading') {
    return {}
  }
  const runnable = botAgentChoices(model, undefined, true, mode)
  const unavailable: Partial<Record<BotAgent, ChatUnavailableReason | 'off'>> = {}
  for (const agent of BOT_AGENTS) {
    if (!runnable.includes(agent)) {
      const check = botAgentAvailability(agent, model, runnable, mode)
      unavailable[agent] = check.kind === 'unavailable' ? check.reason : 'not-installed'
    }
  }
  return unavailable
}

/** Optimistic while loading; host-verified once the menu settles. */
export function resolveDefaultBotAgentSetup(
  settings: BotDefaultAgentSettings | null | undefined,
  model?: BotAgentMenuModel
): DefaultBotAgentSetup {
  return resolveDefaultBotAgentSetupWithChoices(settings, model, (mode) =>
    model ? botAgentChoices(model, undefined, true, mode) : []
  )
}
