import type { ProviderAppChat } from '../ai-vault/contracts/provider-app-chat-types'
import {
  getRepoExecutionHostIdOrDefault,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../execution-host/execution-host'
import type { Repo } from '../repository/repo-types'
import { normalizeRuntimePathForComparison } from '../file-access/cross-platform-path'
import { isRepoHidden } from '../project/catalog/hidden-projects'
import type { ProviderAppChatRow, Row } from './row-types'

/** Sidebar slot for one app chat row: its 28px line plus the 6px gap the virtualizer adds to non-workspace rows. */
export const PROVIDER_APP_CHAT_ROW_SLOT = 34

/** `repo` is the local registration that owns the folder, which a header for the same id may not carry. */
export type ProviderAppChatEntry = { chat: ProviderAppChat; depth: number; repo: Repo }

/** Files each app chat under the local project at its exact folder, as the apps group them, in the app's order. */
export function groupProviderAppChatsByRepo(
  chats: readonly ProviderAppChat[],
  repos: readonly Repo[],
  defaultHostId: ExecutionHostId
): Map<string, ProviderAppChatEntry[]> {
  const repoByPath = new Map<string, Repo>()
  for (const repo of repos) {
    // A hidden local copy must not lend its chats to a visible same-id registration on another host.
    if (
      getRepoExecutionHostIdOrDefault(repo, defaultHostId) === LOCAL_EXECUTION_HOST_ID &&
      !isRepoHidden(repo)
    ) {
      repoByPath.set(normalizeRuntimePathForComparison(repo.path), repo)
    }
  }
  const chatsByRepo = new Map<string, { repo: Repo; chats: ProviderAppChat[] }>()
  for (const chat of chats) {
    const owner = repoByPath.get(normalizeRuntimePathForComparison(chat.folder))
    if (owner) {
      const group = chatsByRepo.get(owner.id) ?? { repo: owner, chats: [] }
      group.chats.push(chat)
      chatsByRepo.set(owner.id, group)
    }
  }
  const entriesByRepo = new Map<string, ProviderAppChatEntry[]>()
  for (const [repoId, group] of chatsByRepo) {
    entriesByRepo.set(
      repoId,
      orderAsApp(group.chats).map((entry) => ({ ...entry, repo: group.repo }))
    )
  }
  return entriesByRepo
}

const chatKey = (chat: ProviderAppChat): string => `${chat.agent}:${chat.appChatId}`

// Pinned first, then most recent; a chat started from another sits under it, at any depth, as the Claude app nests it.
function orderAsApp(chats: ProviderAppChat[]): { chat: ProviderAppChat; depth: number }[] {
  const byRecency = [...chats].sort(
    (a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt
  )
  const listed = new Set(byRecency.map(chatKey))
  const children = new Map<string, ProviderAppChat[]>()
  const roots: ProviderAppChat[] = []
  for (const chat of byRecency) {
    const parentKey = chat.parentAppChatId ? `${chat.agent}:${chat.parentAppChatId}` : null
    if (parentKey && listed.has(parentKey) && parentKey !== chatKey(chat)) {
      children.set(parentKey, [...(children.get(parentKey) ?? []), chat])
    } else {
      roots.push(chat)
    }
  }
  const ordered: { chat: ProviderAppChat; depth: number }[] = []
  const emitted = new Set<string>()
  const visit = (chat: ProviderAppChat, depth: number): void => {
    if (emitted.has(chatKey(chat))) {
      return
    }
    emitted.add(chatKey(chat))
    ordered.push({ chat, depth })
    for (const child of children.get(chatKey(chat)) ?? []) {
      visit(child, depth + 1)
    }
  }
  roots.forEach((root) => visit(root, 0))
  // Records whose parent links form a loop have no root; list them rather than drop them.
  byRecency.forEach((chat) => visit(chat, 0))
  return ordered
}

/** Appends each expanded project's app chats after its workspaces. */
export function withProviderAppChatRows(
  rows: Row[],
  entriesByRepo: ReadonlyMap<string, readonly ProviderAppChatEntry[]>,
  collapsedGroups: ReadonlySet<string>
): Row[] {
  if (entriesByRepo.size === 0) {
    return rows
  }
  const result: Row[] = []
  let pending: ProviderAppChatRow[] = []
  for (const row of rows) {
    if (row.type === 'header') {
      result.push(...pending)
      pending = []
      const repo = row.repo
      const entries = repo ? entriesByRepo.get(repo.id) : undefined
      if (repo && entries && row.icon.kind === 'project' && !collapsedGroups.has(row.key)) {
        pending = entries.map((entry) => ({
          type: 'provider-app-chat',
          key: `app-chat:${row.key}:${chatKey(entry.chat)}`,
          repo: entry.repo,
          chat: entry.chat,
          depth: entry.depth
        }))
      }
    }
    result.push(row)
  }
  result.push(...pending)
  return result
}
