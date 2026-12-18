import type { ProviderAppChat } from '../ai-vault/contracts/provider-app-chat-types'
import {
  getRepoExecutionHostIdOrDefault,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../execution-host/execution-host'
import type { Repo } from '../repository/repo-types'
import type { ProviderAppChatRow, Row } from './row-types'

/** Sidebar slot for one app chat row: a single 28px line. */
export const PROVIDER_APP_CHAT_ROW_HEIGHT = 28

export type ProviderAppChatEntry = { chat: ProviderAppChat; depth: number }

/** A folder in one spelling for every OS: forward slashes, no trailing slash, case-folded on Windows. */
function comparablePath(path: string): string {
  const slashed = path.replace(/\\/g, '/').replace(/\/+$/, '')
  return /^[a-z]:\//i.test(slashed) || path.includes('\\') ? slashed.toLowerCase() : slashed
}

/** Files each app chat under the local project at its exact folder, as the apps group them, in the app's order. */
export function groupProviderAppChatsByRepo(
  chats: readonly ProviderAppChat[],
  repos: readonly Repo[],
  defaultHostId: ExecutionHostId
): Map<string, ProviderAppChatEntry[]> {
  const repoByPath = new Map<string, Repo>()
  for (const repo of repos) {
    if (getRepoExecutionHostIdOrDefault(repo, defaultHostId) === LOCAL_EXECUTION_HOST_ID) {
      repoByPath.set(comparablePath(repo.path), repo)
    }
  }
  const chatsByRepo = new Map<string, ProviderAppChat[]>()
  for (const chat of chats) {
    const owner = repoByPath.get(comparablePath(chat.folder))
    if (owner) {
      const list = chatsByRepo.get(owner.id) ?? []
      list.push(chat)
      chatsByRepo.set(owner.id, list)
    }
  }
  const entriesByRepo = new Map<string, ProviderAppChatEntry[]>()
  for (const [repoId, list] of chatsByRepo) {
    entriesByRepo.set(repoId, orderAsApp(list))
  }
  return entriesByRepo
}

// Pinned first, then most recent; a chat started from another sits under it, as the Claude app nests it.
function orderAsApp(chats: ProviderAppChat[]): ProviderAppChatEntry[] {
  const byRecency = [...chats].sort(
    (a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt
  )
  const listed = new Set(byRecency.map((chat) => `${chat.agent}:${chat.appChatId}`))
  const children = new Map<string, ProviderAppChat[]>()
  const roots: ProviderAppChat[] = []
  for (const chat of byRecency) {
    const parentKey = chat.parentAppChatId ? `${chat.agent}:${chat.parentAppChatId}` : null
    if (parentKey && listed.has(parentKey)) {
      children.set(parentKey, [...(children.get(parentKey) ?? []), chat])
    } else {
      roots.push(chat)
    }
  }
  return roots.flatMap((root) => [
    { chat: root, depth: 0 },
    ...(children.get(`${root.agent}:${root.appChatId}`) ?? []).map((chat) => ({ chat, depth: 1 }))
  ])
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
        pending = entries.map(({ chat, depth }) => ({
          type: 'provider-app-chat',
          key: `app-chat:${row.key}:${chat.agent}:${chat.appChatId}`,
          repo,
          chat,
          depth
        }))
      }
    }
    result.push(row)
  }
  result.push(...pending)
  return result
}
