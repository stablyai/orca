// Which agents a bot can run on a host, and whether each can start; the desktop's New bot and the
// host's own answer to a phone read it the same way.
import type { ExecutionHostId } from '../execution-host/execution-host'
import {
  agentMenuRowReady,
  agentMenuRowSupportsChat,
  type ChatUnavailableReason,
  type NewTabAgentMenuRow
} from '../agent-launch/picker/agent-launch-picker-rows'
import { listAgentMenuRows } from '../agent-launch/picker/agent-launch-picker-listing'
import {
  BOT_AGENTS,
  BOT_NEW_AGENT_PRIORITY,
  isBotAgent,
  type Bot,
  type BotAgent
} from '../bot-types'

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

/** The host's agent rows a bot chat can run: its agents with a chat, or a reason they have none.
 *  A chat that installs its agent first is left out, as a bot never starts one. An agent's CLI row
 *  stays only beside a chat or a CLI too old for chat, so the + menu's listing reads it the same. */
export function botChatRows(rows: readonly NewTabAgentMenuRow[]): NewTabAgentMenuRow[] {
  const installFirst = (row: NewTabAgentMenuRow) => row.kind === 'chat' && row.setup === true
  const noChat = new Set(
    rows.flatMap((row) =>
      row.kind === 'chat-unavailable' && row.reason !== 'too-old' ? [row.agent] : []
    )
  )
  const chats = new Set(
    rows
      .filter(
        (row) =>
          (agentMenuRowSupportsChat(row) && !installFirst(row)) || row.kind === 'chat-unavailable'
      )
      .map((row) => row.agent)
  )
  return rows.filter(
    (row) =>
      isBotAgent(row.agent) &&
      chats.has(row.agent) &&
      !installFirst(row) &&
      !(row.kind === 'cli' && !row.chat && noChat.has(row.agent))
  )
}

/** Every agent a bot chat can run on a settled host or says why not, in catalog order: what its
 *  + menu finds for a new chat, before any bot's own agent is put first. */
export function hostNewChatAgents(
  model: Extract<BotAgentMenuModel, { state: 'settled' }>
): BotNewChatAgent[] {
  return chatAgentsIn(botChatRows(model.rows), model)
}

function chatAgentsIn(
  rows: readonly NewTabAgentMenuRow[],
  model: Extract<BotAgentMenuModel, { state: 'settled' }>
): BotNewChatAgent[] {
  return BOT_AGENTS.filter((agent) => rows.some((row) => row.agent === agent))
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

/** The bot's own agent first, then the others its + menu lists as the workspace + menu does (only
 *  agents that start as the host is now, all of them when none does, every one for a `search`);
 *  each unavailable one says why. With none, the bot's own agent as it stands here, so the list is
 *  never empty. None while the menu is still learning the host. */
export function botNewChatAgents(
  bot: Pick<Bot, 'agent'>,
  model: BotAgentMenuModel,
  search = false
): BotNewChatAgent[] {
  if (model.state === 'loading') {
    return []
  }
  const rows = botChatRows(model.rows)
  // A CLI too old for chat counts as ready to the listing, but starts no side chat.
  const anyStarts = rows.some(agentMenuRowSupportsChat)
  const listed = search || !anyStarts ? rows : listAgentMenuRows(rows, '', bot.agent)
  const enabled = ownAgentFirst(bot.agent, chatAgentsIn(listed, model))
  return enabled.length > 0 ? enabled : [botAgentWithoutChat(bot.agent, model)]
}

/** The bot's own agent when its host runs no side chat on it, and why. */
function botAgentWithoutChat(
  agent: BotAgent,
  model: Extract<BotAgentMenuModel, { state: 'settled' }>
): BotNewChatAgent {
  const own = botAgentOnHost(agent, model)
  if (own.unavailable) {
    return own
  }
  // Installed with no chat it can run here, or only offered to install first.
  const installed = model.rows.some(
    (row) => row.agent === agent && !(row.kind === 'chat' && row.setup)
  )
  return {
    agent,
    unavailable: installed
      ? 'not-on-host'
      : model.detection.detectedIds === null
        ? 'check-failed'
        : 'not-installed'
  }
}

/** What an agent's home offers to start from its + menu, beside New Home Chat (every person's own). A
 *  shared agent's chats run on its owner's computer, so it offers the agents its owner's menu does
 *  (`ownerAgents`, its own alone until that answers). A teammate's terminals, pages and files open
 *  in their own workspace on that computer, and its simulator streams to their own tab, so
 *  `'teammate'` offers the owner's tabs except agent settings (this computer's). */
export type BotHomeOffers = {
  agents: BotNewChatAgent[]
  /** What typing an agent's name finds: every agent, as in the workspace + menu's search. */
  searchAgents: BotNewChatAgent[]
  workspaceTabs: 'all' | 'teammate'
}

export function botHomeOffers(
  bot: Pick<Bot, 'agent'>,
  model: BotAgentMenuModel,
  shared: { ownerAgents: readonly BotNewChatAgent[] | null } | null
): BotHomeOffers {
  if (!shared) {
    return {
      agents: botNewChatAgents(bot, model),
      searchAgents: botNewChatAgents(bot, model, true),
      workspaceTabs: 'all'
    }
  }
  const agents = hostBotSideChatAgents(bot, shared.ownerAgents)
  return { agents, searchAgents: agents, workspaceTabs: 'teammate' }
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
 *  That agent can't run here as it is, so its row is not ready: it sorts after the agents that run
 *  here and never counts as one (`botAgentUnavailableHere` says why). */
export function rowsKeepingBotAgent(
  rows: readonly NewTabAgentMenuRow[],
  agent: BotAgent,
  executionHostId: ExecutionHostId
): readonly NewTabAgentMenuRow[] {
  return rows.some((row) => row.agent === agent && agentMenuRowSupportsChat(row))
    ? rows
    : [...rows, { kind: 'chat', agent, setup: true, executionHostId }]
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
