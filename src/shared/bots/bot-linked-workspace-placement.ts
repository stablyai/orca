import type { BotChatWorkspaceLink } from './chat-tree/bot-chat-tree'
import { LOCAL_EXECUTION_HOST_ID } from '../execution-host/execution-host'
import { botWorkspaceHostKey } from './workspaces/bot-workspace-chats'

export type BotSidebarWorkspaceLinkIdentity = {
  id: string
  hostId?: string
  instanceId?: string
}

export function botSidebarWorkspaceLinkKey(row: BotSidebarWorkspaceLinkIdentity): string {
  return botWorkspaceHostKey(row.hostId ?? LOCAL_EXECUTION_HOST_ID, row.id)
}

export function placeLinkedWorkspaces<T>(
  links: readonly BotChatWorkspaceLink[] | undefined,
  catalog: readonly T[],
  identityOf: (row: T) => BotSidebarWorkspaceLinkIdentity | undefined
) {
  const placement = {
    roots: new Array<T>(),
    workspaceLinksByHost: new Map<string, BotChatWorkspaceLink>(),
    linkedChats: new Set<string>()
  }
  if (!links?.length) {
    return placement
  }
  const linkedByWorkspace = new Map(links.map((link) => [link.workspaceId, link]))
  for (const row of catalog) {
    const identity = identityOf(row)
    if (!identity?.instanceId) {
      continue
    }
    const link = linkedByWorkspace.get(identity.id)
    if (link?.instanceId === identity.instanceId) {
      const { chatId } = link
      placement.roots.push(row)
      placement.workspaceLinksByHost.set(botSidebarWorkspaceLinkKey(identity), link)
      placement.linkedChats.add(chatId)
    }
  }
  return placement
}
