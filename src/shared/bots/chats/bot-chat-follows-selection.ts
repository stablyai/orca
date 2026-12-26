// Which bot chat the middle selection belongs to.
import { LOCAL_EXECUTION_HOST_ID } from '../../execution-host/execution-host'

export type BotChatOwner = {
  hostId: string
  botId: string
  chatId: string
}

export type BotChatFollowWorker = {
  worktreeId?: string
  paneKey?: string
  /** As the bot's runtime names it: absent or `local` is the bot's own host. */
  hostId?: string
}

/** A `bots.chatTree` chat, as far as ownership needs it. */
export type BotChatFollowChat = {
  chatId: string
  liveSessionId?: string
  running: readonly BotChatFollowWorker[]
  finished: readonly BotChatFollowWorker[]
}

/** One bot's chats, as far as a settled `bots.chatTree` read can say. */
export type BotChatFollowCatalog = {
  hostId: string
  botId: string
  /** The bot's home chat session, used only when no listed chat already names it. */
  homeChatId: string | null
  chats: readonly BotChatFollowChat[]
  /** Workspaces under each chat; also files hand-placed ones under Home, which shows but does not own them. */
  workspaceChats: Readonly<Record<string, string>>
  /** Only Dispatch and chat-origin placements, keyed by `${hostId}\0${worktreeId}` in the runtime's host terms. */
  workspaceChatsByHost?: Readonly<Record<string, string>> | undefined
}

export type BotChatSelection = {
  workspaceId: string | null
  contentType: string | null
  entityId: string | null
  tabId: string | null
  paneKey: string | null
  /** The selected workspace's execution host. */
  hostId?: string | null
}

const SEP = '\u0000'

export function botChatSelectionKey(selection: BotChatSelection): string {
  return [
    selection.workspaceId ?? '',
    selection.tabId ?? '',
    selection.contentType ?? '',
    selection.entityId ?? '',
    selection.paneKey ?? '',
    selection.hostId ?? ''
  ].join(SEP)
}

export function botChatSelectionFromKey(key: string): BotChatSelection {
  const [workspaceId = '', tabId = '', contentType = '', entityId = '', paneKey = '', hostId = ''] =
    key.split(SEP)
  return {
    workspaceId: workspaceId || null,
    tabId: tabId || null,
    contentType: contentType || null,
    entityId: entityId || null,
    paneKey: paneKey || null,
    hostId: hostId || null
  }
}

/** One key per bot chat, across hosts. */
export function botChatOwnerKey(owner: BotChatOwner): string {
  return `${owner.hostId}${SEP}${owner.botId}${SEP}${owner.chatId}`
}

function chatForSession(catalog: BotChatFollowCatalog, entityId: string): string | null {
  for (const chat of catalog.chats) {
    if (chat.chatId === entityId || chat.liveSessionId === entityId) {
      return chat.chatId
    }
  }
  return catalog.homeChatId === entityId ? catalog.homeChatId : null
}

/** The bot's runtime stamps its own host `local` (or nothing); read that as the bot's host. */
function viewerHost(stamp: string | undefined, botHostId: string): string {
  return !stamp || stamp === LOCAL_EXECUTION_HOST_ID ? botHostId : stamp
}

/** The chat a Dispatch or chat origin placed the workspace under. The bare map also files
 *  hand-placed workspaces under Home for display, which is not evidence of an owning chat. */
function placedChat(
  catalog: BotChatFollowCatalog,
  workspaceId: string,
  hostId: string | null | undefined
): string | undefined {
  const byHost = catalog.workspaceChatsByHost
  if (!byHost) {
    // An older host's bare map also merges same-id workspaces on two hosts: leave it to the workers.
    if (hostId) {
      return undefined
    }
    const placed = catalog.workspaceChats[workspaceId]
    const home = catalog.homeChatId ? chatForSession(catalog, catalog.homeChatId) : null
    return placed === home ? undefined : placed
  }
  const suffix = `${SEP}${workspaceId}`
  let placed: string | undefined
  let explicit = false
  for (const [key, chatId] of Object.entries(byHost)) {
    if (!key.endsWith(suffix)) {
      continue
    }
    const stamp = key.slice(0, -suffix.length)
    if (hostId && viewerHost(stamp, catalog.hostId) !== hostId) {
      continue
    }
    // A key that names the host beats the runtime's `local` stamp for the same host.
    const named = stamp !== LOCAL_EXECUTION_HOST_ID
    if (placed === undefined || (named && !explicit)) {
      placed = chatId
      explicit = named
    }
  }
  return placed
}

function addOwner(
  found: Map<string, BotChatOwner>,
  catalog: BotChatFollowCatalog,
  chatId: string | null | undefined
): void {
  if (!chatId) {
    return
  }
  const owner = { hostId: catalog.hostId, botId: catalog.botId, chatId }
  found.set(botChatOwnerKey(owner), owner)
}

function onlyOwner(found: Map<string, BotChatOwner>): BotChatOwner | null {
  if (found.size !== 1) {
    return null
  }
  return found.values().next().value ?? null
}

/**
 * The one bot chat this selection belongs to.
 * A listed session wins, then a workspace a Dispatch placed, then a worker's own workspace or pane.
 * Anything still unmapped stays unknown: the client does not treat it as the home chat.
 */
export function botChatOwningSelection(
  selection: BotChatSelection,
  catalogs: readonly BotChatFollowCatalog[]
): BotChatOwner | null {
  if (
    selection.contentType === 'agent-session' &&
    selection.entityId &&
    selection.entityId.length > 0
  ) {
    const bySession = new Map<string, BotChatOwner>()
    for (const catalog of catalogs) {
      addOwner(bySession, catalog, chatForSession(catalog, selection.entityId))
    }
    if (bySession.size > 0) {
      return onlyOwner(bySession)
    }
  }

  if (selection.workspaceId) {
    const byWorkspace = new Map<string, BotChatOwner>()
    for (const catalog of catalogs) {
      addOwner(byWorkspace, catalog, placedChat(catalog, selection.workspaceId, selection.hostId))
    }
    if (byWorkspace.size > 0) {
      return onlyOwner(byWorkspace)
    }
  }

  const byWorker = new Map<string, BotChatOwner>()
  for (const catalog of catalogs) {
    for (const chat of catalog.chats) {
      const matched = [...chat.running, ...chat.finished].some(
        (worker) =>
          (selection.paneKey != null &&
            selection.paneKey.length > 0 &&
            worker.paneKey === selection.paneKey) ||
          (selection.workspaceId != null &&
            worker.worktreeId === selection.workspaceId &&
            (!selection.hostId || viewerHost(worker.hostId, catalog.hostId) === selection.hostId))
      )
      if (matched) {
        addOwner(byWorker, catalog, chat.chatId)
      }
    }
  }
  return onlyOwner(byWorker)
}
