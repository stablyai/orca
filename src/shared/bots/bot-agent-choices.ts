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
  BOT_NEW_AGENT_PRIORITY,
  isCustomBotAgentId,
  type Bot,
  type BotAgent,
  type CustomBotAgentId
} from '../bot-types'

export type BotCustomAgentChoice = {
  agent: CustomBotAgentId
  label?: string
  missing?: boolean
}

/** What these choices read of a host's agent menu; `detectedIds` is null when the check failed. */
export type BotAgentMenuModel =
  | { state: 'loading' }
  | {
      state: 'settled'
      rows: readonly NewTabAgentMenuRow[]
      customAgents?: readonly BotCustomAgentChoice[]
      detection: { detectedIds: readonly string[] | null }
    }

export type BotNewChatAgent = {
  agent: BotAgent
  label?: string
  /** Absent while it can start, or while the menu has not settled what this host offers. */
  unavailable?: ChatUnavailableReason
}

/** Whether `agent`'s chat can start here, as its agent row says. */
function botAgentOnHost(
  agent: BotAgent,
  model: Extract<BotAgentMenuModel, { state: 'settled' }>
): BotNewChatAgent {
  if (isCustomBotAgentId(agent)) {
    const custom = model.customAgents?.find((entry) => entry.agent === agent)
    if (!custom) {
      return {
        agent,
        unavailable: model.detection.detectedIds === null ? 'check-failed' : 'not-installed'
      }
    }
    return custom.missing
      ? { agent, ...(custom.label ? { label: custom.label } : {}), unavailable: 'not-installed' }
      : { agent, ...(custom.label ? { label: custom.label } : {}) }
  }
  const own = model.rows.filter((entry) => entry.agent === agent)
  if (own.length === 0) {
    // No row: the agent is not on this host, or the host could not be asked.
    return {
      agent,
      unavailable: model.detection.detectedIds === null ? 'check-failed' : 'not-installed'
    }
  }
  // A bot runs a chat, so an unavailable chat row wins over the agent's CLI row wherever it sits.
  const unavailable = own.find((entry) => entry.kind === 'chat-unavailable')
  return unavailable ? { agent, unavailable: unavailable.reason } : { agent }
}

/** Whether the user has `agent` here: the menu's rows already leave out agents disabled in Agent
 *  settings, and a chat that only offers to install the agent first doesn't count. */
function botAgentEnabledOnHost(agent: BotAgent, rows: readonly NewTabAgentMenuRow[]): boolean {
  return rows.some((row) => row.agent === agent && !(row.kind === 'chat' && row.setup))
}

/** Every agent enabled on a settled host that can run there or says why not, in catalog order: what
 *  its + menu offers for a new chat, before any bot's own agent is put first. */
export function hostNewChatAgents(
  model: Extract<BotAgentMenuModel, { state: 'settled' }>
): BotNewChatAgent[] {
  const builtin = BOT_AGENTS.filter((agent) => botAgentEnabledOnHost(agent, model.rows))
    .map((agent) => botAgentOnHost(agent, model))
    .filter((entry) => entry.unavailable !== 'not-installed')
  const custom = (model.customAgents ?? [])
    .filter((entry) => !entry.missing)
    .map(
      (entry): BotNewChatAgent => ({
        agent: entry.agent,
        ...(entry.label ? { label: entry.label } : {})
      })
    )
  return [...builtin, ...custom]
}

function ownAgentFirst(agent: BotAgent, entries: readonly BotNewChatAgent[]): BotNewChatAgent[] {
  return [
    ...entries.filter((entry) => entry.agent === agent),
    ...entries.filter((entry) => entry.agent !== agent)
  ]
}

/** The bot's own agent first, then every other agent enabled here; each unavailable one says why,
 *  as agent rows do. With none enabled, the bot's own agent as it stands here, so the list is never
 *  empty. Only the bot's own while the menu is still learning the host. */
export function botNewChatAgents(
  bot: Pick<Bot, 'agent'>,
  model: BotAgentMenuModel
): BotNewChatAgent[] {
  if (model.state === 'loading') {
    return [{ agent: bot.agent }]
  }
  const enabled = ownAgentFirst(bot.agent, hostNewChatAgents(model))
  return enabled.length > 0 ? enabled : [botAgentOnHost(bot.agent, model)]
}

/** What an agent's home offers to start from its + menu, beside New Home Chat (every person's own). A
 *  shared agent's chats run on its owner's computer, so it offers the agents its owner's menu does
 *  (`ownerAgents`, its own alone until that answers). A teammate's terminals, pages and files open
 *  in their own workspace on that computer, and its simulator streams to their own tab, so
 *  `'teammate'` offers the owner's tabs except agent settings (this computer's). */
export type BotHomeOffers = {
  agents: BotNewChatAgent[]
  workspaceTabs: 'all' | 'teammate'
}

export function botHomeOffers(
  bot: Pick<Bot, 'agent'>,
  model: BotAgentMenuModel,
  shared: { ownerAgents: readonly BotNewChatAgent[] | null } | null
): BotHomeOffers {
  if (!shared) {
    return { agents: botNewChatAgents(bot, model), workspaceTabs: 'all' }
  }
  const owner = ownAgentFirst(bot.agent, shared.ownerAgents ?? [])
  return {
    agents: owner.length > 0 ? owner : [{ agent: bot.agent }],
    workspaceTabs: 'teammate'
  }
}

/** The agents a bot can be set to here: the installed ones, and `current` always; empty while the
 *  menu is still learning the host. `installedOnly` drops chats that would install their agent first,
 *  so a new bot's default (`newBotAgent`) is never an agent the host lacks. */
export function botAgentChoices(
  model: BotAgentMenuModel,
  current?: BotAgent,
  installedOnly = false
): BotAgent[] {
  if (model.state === 'loading') {
    return current ? [current] : []
  }
  const builtin: BotAgent[] = BOT_AGENTS.filter(
    (agent) =>
      agent === current ||
      model.rows.some(
        (row) =>
          row.agent === agent &&
          agentMenuRowSupportsChat(row) &&
          (!installedOnly || agentMenuRowReady(row))
      )
  )
  const custom: BotAgent[] = (model.customAgents ?? [])
    .filter((entry) => entry.agent === current || !installedOnly || !entry.missing)
    .map((entry) => entry.agent)
  if (current && isCustomBotAgentId(current) && !custom.includes(current)) {
    custom.push(current)
  }
  return [...new Set([...builtin, ...custom])]
}

/** The host's default agent when a bot can start it there as it is now, not by installing it first:
 *  the menu leads with chats the host runs now, so an install-first default doesn't beat a ready one. */
export function readyBotDefaultAgent(
  model: BotAgentMenuModel,
  defaultAgent: string | null | undefined
): BotAgent | undefined {
  return botAgentChoices(model, undefined, true).find((agent) => agent === defaultAgent)
}

/** A new bot's agent from `choices`: the host's default agent when a bot can run it, else the
 *  highest-priority choice. */
export function newBotAgent(
  choices: readonly BotAgent[],
  defaultAgent: string | null | undefined
): BotAgent | undefined {
  return (
    choices.find((agent) => agent === defaultAgent) ??
    BOT_NEW_AGENT_PRIORITY.find((agent) => choices.includes(agent)) ??
    choices[0]
  )
}

/** Whether New bot on this host can make a bot on `agent` (it is among `choices`), and why not as its
 *  agent row says, or `off` when it is installed but turned off in Agent settings; checking while the
 *  menu learns the host. */
export function botAgentAvailability(
  agent: BotAgent,
  model: BotAgentMenuModel,
  choices: readonly BotAgent[]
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
  return {
    kind: 'unavailable',
    reason: off ? 'off' : (botAgentOnHost(agent, model).unavailable ?? 'not-installed')
  }
}

/** Each bot agent that can't run here as it is now, and why: New bot's reason, or `not-installed`
 *  for one it only offers to install first. */
export function botAgentsNotRunnable(
  model: BotAgentMenuModel
): Partial<Record<BotAgent, ChatUnavailableReason | 'off'>> {
  if (model.state === 'loading') {
    return {}
  }
  const runnable = botAgentChoices(model, undefined, true)
  const unavailable: Partial<Record<BotAgent, ChatUnavailableReason | 'off'>> = {}
  for (const agent of BOT_AGENTS) {
    if (!runnable.includes(agent)) {
      const check = botAgentAvailability(agent, model, runnable)
      unavailable[agent] = check.kind === 'unavailable' ? check.reason : 'not-installed'
    }
  }
  for (const entry of model.customAgents ?? []) {
    if (!runnable.includes(entry.agent)) {
      const check = botAgentAvailability(entry.agent, model, runnable)
      unavailable[entry.agent] = check.kind === 'unavailable' ? check.reason : 'not-installed'
    }
  }
  return unavailable
}
