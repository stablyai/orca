// The one test for "this tab is the agent's Home": placement, locks and pin rules all ask it.
import type { Bot } from '../../bot-types'
import type { Tab } from '../../workspace-layout/tab-groups/tab-types'
import {
  isRemoteExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../execution-host/execution-host'
import {
  workspaceHomeSessionId,
  workspaceMatchesHostedChatTab
} from '../work/workspace-agent-resolution'
import { isPersonWorkspaceKey } from '../../workspace/identity/person-workspace-key'
import { folderWorkspaceKey } from '../../workspace/identity/workspace-scope'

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

/** Whether chats saved without a host in the bot's workspace are this app's: only its records can say. */
export type HostlessChatsAreLocal = () => boolean
const NO_HOSTLESS_CHATS: HostlessChatsAreLocal = () => false

/**
 * The dedicated home workspace and owning host identify its chats, never their names or order.
 * A chat saved without a host is a local bot's only when `hostlessAreLocal` vouches for the
 * workspace; a paired or SSH bot never claims one.
 */
export function isHostedBotChatTab(
  tab: HostedChatTab,
  bot: HostedBotHome | null,
  hostlessAreLocal: HostlessChatsAreLocal = NO_HOSTLESS_CHATS
): boolean {
  return (
    bot !== null &&
    tab.contentType === 'agent-session' &&
    (tab.executionHostId || isPersonWorkspaceKey(tab.worktreeId)
      ? workspaceMatchesHostedChatTab(tab, bot)
      : bot.hostId === LOCAL_EXECUTION_HOST_ID &&
        tab.worktreeId === folderWorkspaceKey(bot.folderWorkspaceId) &&
        hostlessAreLocal())
  )
}

export function isLocalBotChatTab(
  tab: HostedChatTab,
  bot: HostedBotHome | null,
  hostlessAreLocal?: HostlessChatsAreLocal
): boolean {
  return bot?.hostId === LOCAL_EXECUTION_HOST_ID && isHostedBotChatTab(tab, bot, hostlessAreLocal)
}

export function isBotSideChatTab(
  tab: HostedChatTab,
  bot: HostedBotHome | null,
  hostlessAreLocal?: HostlessChatsAreLocal
): boolean {
  return (
    workspaceHomeSessionId(bot, tab.worktreeId) != null &&
    isHostedBotChatTab(tab, bot, hostlessAreLocal) &&
    !isBotHomeTab(tab, bot)
  )
}

/** A side chat held on another host, whose pin only that host can keep; one this window holds pins like any chat. */
export function isPinRefusedSideChatTab(
  tab: HostedChatTab,
  bot: HostedBotHome | null,
  hostlessAreLocal?: HostlessChatsAreLocal
): boolean {
  return (
    isRemoteExecutionHostId(tab.executionHostId) && isBotSideChatTab(tab, bot, hostlessAreLocal)
  )
}

/** Publication precedes age: a preview cannot displace the oldest ready Home. */
export function selectLocalBotHomeTabs(
  tabs: readonly Tab[],
  bot: HostedBotHome,
  hostlessAreLocal?: HostlessChatsAreLocal
): { home: Tab; duplicates: Tab[] } | null {
  const homes = tabs
    .filter((tab) => isLocalBotChatTab(tab, bot, hostlessAreLocal) && isBotHomeTab(tab, bot))
    .sort(
      (left, right) =>
        Number(left.isPreview === true) - Number(right.isPreview === true) ||
        left.createdAt - right.createdAt ||
        (left.id < right.id ? -1 : left.id > right.id ? 1 : 0)
    )
  const [home, ...duplicates] = homes
  return home && !home.isPreview ? { home, duplicates } : null
}
