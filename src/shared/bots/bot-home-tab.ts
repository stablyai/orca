// The one test for "this tab is the agent's Home": placement, locks and pin rules all ask it.
import type { Bot } from '../bot-types'
import type { Tab } from '../workspace-layout/tab-groups/tab-types'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '../execution-host/execution-host'
import { folderWorkspaceKey } from '../workspace/identity/workspace-scope'
import { parsePersonWorkspaceKey } from '../workspace/identity/person-workspace-key'
import { botHome } from './bot-home-of'

type ChatTab = Pick<Tab, 'contentType' | 'entityId'> & Partial<Pick<Tab, 'worktreeId'>>
type HomeAgent = Pick<Bot, 'chatSessionId'> & Partial<Pick<Bot, 'id' | 'shares'>>

const TEAMMATE_VIEW_ENV_PREFIX = 'teammate-view:'

/** The Home chat session id for `workspaceId`: a teammate's share Home inside `person:`, else the agent's own Home. */
export function workspaceHomeSessionId(
  agent: HomeAgent | null,
  workspaceId?: string | null
): string | null {
  if (agent === null) {
    return null
  }
  const person = workspaceId ? parsePersonWorkspaceKey(workspaceId) : null
  if (!person) {
    return agent.chatSessionId
  }
  if (agent.id !== undefined && agent.id !== person.botId) {
    return null
  }
  return agent.shares !== undefined
    ? botHome(agent, { accountId: person.accountId })
    : agent.chatSessionId
}

/** The agent whose page holds `tab` is `bot`; Home is the chat that workspace's pointer names. */
export function isBotHomeTab(tab: ChatTab, bot: HomeAgent | null): boolean {
  const homeSessionId = workspaceHomeSessionId(bot, tab.worktreeId)
  return (
    homeSessionId !== null && tab.contentType === 'agent-session' && tab.entityId === homeSessionId
  )
}

type HostedBotHome = Pick<Bot, 'chatSessionId' | 'folderWorkspaceId'> &
  Partial<Pick<Bot, 'id' | 'shares'>> & { hostId: ExecutionHostId }
type HostedChatTab = ChatTab & Pick<Tab, 'worktreeId' | 'executionHostId'>

function matchesViewExecutionHost(tabHostId: Tab['executionHostId'], workspaceId: string): boolean {
  const parsed = parseExecutionHostId(tabHostId)
  return (
    parsed?.kind === 'runtime' &&
    parsed.environmentId === `${TEAMMATE_VIEW_ENV_PREFIX}${workspaceId}`
  )
}

/** The dedicated home workspace and owning host identify its chats, never their names or order. */
export function isHostedBotChatTab(tab: HostedChatTab, bot: HostedBotHome | null): boolean {
  if (bot === null || tab.contentType !== 'agent-session') {
    return false
  }
  const person = parsePersonWorkspaceKey(tab.worktreeId)
  if (person) {
    return (
      person.folderWorkspaceId === bot.folderWorkspaceId &&
      (bot.id === undefined || person.botId === bot.id) &&
      (tab.executionHostId === bot.hostId ||
        (bot.hostId === LOCAL_EXECUTION_HOST_ID &&
          matchesViewExecutionHost(tab.executionHostId, tab.worktreeId)))
    )
  }
  return (
    tab.executionHostId === bot.hostId &&
    tab.worktreeId === folderWorkspaceKey(bot.folderWorkspaceId)
  )
}

export function isLocalBotChatTab(tab: HostedChatTab, bot: HostedBotHome | null): boolean {
  return bot !== null && bot.hostId === LOCAL_EXECUTION_HOST_ID && isHostedBotChatTab(tab, bot)
}

export function isBotSideChatTab(tab: HostedChatTab, bot: HostedBotHome | null): boolean {
  return (
    workspaceHomeSessionId(bot, tab.worktreeId) != null &&
    isHostedBotChatTab(tab, bot) &&
    !isBotHomeTab(tab, bot)
  )
}

/** Publication precedes age: a preview cannot displace the oldest ready Home. */
export function selectLocalBotHomeTabs(
  tabs: readonly Tab[],
  bot: HostedBotHome
): { home: Tab; duplicates: Tab[] } | null {
  const homes = tabs
    .filter((tab) => isLocalBotChatTab(tab, bot) && isBotHomeTab(tab, bot))
    .sort(
      (left, right) =>
        Number(left.isPreview === true) - Number(right.isPreview === true) ||
        left.createdAt - right.createdAt ||
        (left.id < right.id ? -1 : left.id > right.id ? 1 : 0)
    )
  const [home, ...duplicates] = homes
  return home && !home.isPreview ? { home, duplicates } : null
}
