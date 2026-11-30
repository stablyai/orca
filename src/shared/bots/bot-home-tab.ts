// The one test for "this tab is the agent's Home": placement, locks and pin rules all ask it.
import type { Bot } from '../bot-types'
import type { Tab } from '../workspace-layout/tab-groups/tab-types'
import { LOCAL_EXECUTION_HOST_ID, type ExecutionHostId } from '../execution-host/execution-host'
import { workspaceHomeSessionId, workspaceMatchesHostedChatTab } from './workspace-agent-resolution'

type ChatTab = Pick<Tab, 'contentType' | 'entityId'> & Partial<Pick<Tab, 'worktreeId'>>
type HomeAgent = Pick<Bot, 'chatSessionId'> &
  Partial<Pick<Bot, 'id' | 'shares' | 'folderWorkspaceId'>>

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

/** The dedicated home workspace and owning host identify its chats, never their names or order. */
export function isHostedBotChatTab(tab: HostedChatTab, bot: HostedBotHome | null): boolean {
  return (
    bot !== null && tab.contentType === 'agent-session' && workspaceMatchesHostedChatTab(tab, bot)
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
