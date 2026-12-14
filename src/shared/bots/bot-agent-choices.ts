// Which agents a bot can run on a host, and whether each can start; the desktop's New bot and the
// host's own answer to a phone read it the same way.
import {
  agentMenuRowReady,
  agentMenuRowSupportsChat,
  type ChatUnavailableReason,
  type NewTabAgentMenuRow
} from '../agent-launch/picker/agent-launch-picker-rows'
import { BOT_AGENTS, BOT_NEW_AGENT_PRIORITY, isBotAgent, type BotAgent } from '../bot-types'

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
 *  stays only beside a chat or a CLI too old for chat, so a working CLI keeps that agent listed as
 *  in the workspace's + menu while one with no chat here waits for a search. */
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
 *  + menu offers for a new chat, as a phone or a teammate's Orca reads it. */
export function hostNewChatAgents(
  model: Extract<BotAgentMenuModel, { state: 'settled' }>
): BotNewChatAgent[] {
  const rows = botChatRows(model.rows)
  return BOT_AGENTS.filter((agent) => rows.some((row) => row.agent === agent))
    .map((agent) => botAgentOnHost(agent, model))
    .filter((entry) => entry.unavailable !== 'not-installed')
}

/** A bot's side chats on a host whose + menu answered from another client (a teammate's Orca, a
 *  phone): the host's `hostNewChatAgents`, the bot's own agent first; that agent alone until the
 *  host answers, or when it lists none. */
export function hostBotSideChatAgents<Reason, Agent extends string>(
  bot: { agent: Agent },
  hostAgents: readonly BotNewChatAgent<Reason, Agent>[] | null
): BotNewChatAgent<Reason, Agent>[] {
  const listed = [
    ...(hostAgents ?? []).filter((entry) => entry.agent === bot.agent),
    ...(hostAgents ?? []).filter((entry) => entry.agent !== bot.agent)
  ]
  return listed.length > 0 ? listed : [{ agent: bot.agent }]
}

/** A host's answered side-chat agents as its agent rows, for a client that only has that answer. A
 *  CLI too old for chat still works there, so it keeps its CLI row as `botChatRows` does. */
export function hostNewChatRows(agents: readonly BotNewChatAgent[]): NewTabAgentMenuRow[] {
  return agents.flatMap(({ agent, unavailable }): NewTabAgentMenuRow[] =>
    !unavailable
      ? [{ kind: 'chat', agent }]
      : unavailable === 'too-old'
        ? [
            { kind: 'chat-unavailable', agent, reason: unavailable },
            { kind: 'cli', agent }
          ]
        : [{ kind: 'chat-unavailable', agent, reason: unavailable }]
  )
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
