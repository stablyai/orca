import type { BotChatWorkspaceLink } from './bot-chat-tree'

export function placeLinkedWorkspaces<T>(
  links: readonly BotChatWorkspaceLink[] | undefined,
  catalog: readonly T[],
  workspaceChats: Readonly<Record<string, string>>,
  identityOf: (row: T) => { id: string; instanceId?: string } | undefined
): { roots: T[]; workspaceChats: Record<string, string>; linkedChats: Set<string> } {
  const placement = {
    roots: new Array<T>(),
    workspaceChats: { ...workspaceChats },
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
      placement.workspaceChats[identity.id] = chatId
      placement.linkedChats.add(chatId)
    }
  }
  return placement
}
