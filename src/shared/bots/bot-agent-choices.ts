// Which agents a bot can run on a host, and whether each can start; the desktop's New bot and the
// host's own answer to a phone read it the same way.
import type { ExecutionHostId } from '../execution-host/execution-host'
import {
  agentMenuRowReady,
  agentMenuRowSupportsChat,
  type ChatUnavailableReason,
  type NewTabAgentMenuRow
} from '../agent-launch/picker/agent-launch-picker-rows'
import { BOT_AGENTS, BOT_NEW_AGENT_PRIORITY, type Bot, type BotAgent } from '../bot-types'

/** What these choices read of a host's agent menu; `detectedIds` is null when the check failed. */
export type BotAgentMenuModel =
  | { state: 'loading' }
  | {
      state: 'settled'
      rows: readonly NewTabAgentMenuRow[]
      detection: { detectedIds: readonly string[] | null }
    }

export type BotNewChatAgent<Reason = ChatUnavailableReason, Agent extends string = BotAgent> = {
  agent: Agent
  /** Absent while it can start, or while the menu has not settled what this host offers. */
  unavailable?: Reason
}

/** Whether `agent`'s chat can start here, as its agent row says. */
function botAgentOnHost(
  agent: BotAgent,
  model: Extract<BotAgentMenuModel, { state: 'settled' }>
): BotNewChatAgent {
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
  return BOT_AGENTS.filter((agent) => botAgentEnabledOnHost(agent, model.rows))
    .map((agent) => botAgentOnHost(agent, model))
    .filter((entry) => entry.unavailable !== 'not-installed')
}

function ownAgentFirst<Reason, Agent extends string>(
  agent: Agent,
  entries: readonly BotNewChatAgent<Reason, Agent>[]
): BotNewChatAgent<Reason, Agent>[] {
  return [
    ...entries.filter((entry) => entry.agent === agent),
    ...entries.filter((entry) => entry.agent !== agent)
  ]
}

/** The bot's own agent first, then every other agent enabled here; each unavailable one says why,
 *  as agent rows do. With none enabled, the bot's own agent as it stands here, so the list is never
 *  empty. None while the menu is still learning the host. */
export function botNewChatAgents(
  bot: Pick<Bot, 'agent'>,
  model: BotAgentMenuModel
): BotNewChatAgent[] {
  if (model.state === 'loading') {
    return []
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
  return { agents: hostBotSideChatAgents(bot, shared.ownerAgents), workspaceTabs: 'teammate' }
}

/** A bot's side chats on a host whose + menu answered from another client (a teammate's Orca, a
 *  phone): the host's `hostNewChatAgents`, the bot's own agent first; that agent alone until the
 *  host answers, or when it lists none. */
export function hostBotSideChatAgents<Reason, Agent extends string>(
  bot: { agent: Agent },
  hostAgents: readonly BotNewChatAgent<Reason, Agent>[] | null
): BotNewChatAgent<Reason, Agent>[] {
  const listed = ownAgentFirst(bot.agent, hostAgents ?? [])
  return listed.length > 0 ? listed : [{ agent: bot.agent }]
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
  return BOT_AGENTS.filter(
    (agent) =>
      agent === current ||
      model.rows.some(
        (row) =>
          row.agent === agent &&
          agentMenuRowSupportsChat(row) &&
          (!installedOnly || agentMenuRowReady(row))
      )
  )
}

/** A new bot's agent among those a bot can start here as it is now, not by installing them first: the
 *  host's default agent, else the highest-priority one; none when the host runs none yet. So an
 *  install-first agent never beats a ready one. */
export function readyBotDefaultAgent(
  model: BotAgentMenuModel,
  defaultAgent: string | null | undefined
): BotAgent | undefined {
  return newBotAgent(botAgentChoices(model, undefined, true), defaultAgent)
}

/** A new bot's agent from `choices`: `defaultAgent` when among them (`readyBotDefaultAgent`, so a
 *  ready agent), else the highest-priority choice. */
export function newBotAgent(
  choices: readonly BotAgent[],
  defaultAgent: string | null | undefined
): BotAgent | undefined {
  return (
    choices.find((agent) => agent === defaultAgent) ??
    BOT_NEW_AGENT_PRIORITY.find((agent) => choices.includes(agent))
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
  return unavailable
}

/** An existing bot's Settings rows: the host's, plus a chat row for the bot's own agent when the host
 *  offers it none (turned off, or no chat here), so the picker still shows what the bot is set to.
 *  The row claims no install: the picker places that agent after the ones that run here and says
 *  why it can't run (`botAgentUnavailableHere`). */
export function rowsKeepingBotAgent(
  rows: readonly NewTabAgentMenuRow[],
  agent: BotAgent,
  executionHostId: ExecutionHostId
): readonly NewTabAgentMenuRow[] {
  return rows.some((row) => row.agent === agent && agentMenuRowSupportsChat(row))
    ? rows
    : [...rows, { kind: 'chat', agent, executionHostId }]
}

/** Why the bot's own agent can't run here as it is now: turned off in Agent settings, or its agent
 *  row's reason (an install-first chat counts as not installed); none while it can or the menu loads. */
export function botAgentUnavailableHere(
  agent: BotAgent,
  model: BotAgentMenuModel,
  disabled: readonly string[] | null | undefined
): ChatUnavailableReason | 'off' | undefined {
  if (model.state === 'loading') {
    return undefined
  }
  return disabled?.includes(agent) ? 'off' : botAgentsNotRunnable(model)[agent]
}
