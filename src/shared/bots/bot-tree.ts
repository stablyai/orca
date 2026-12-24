// `orca bot tree`: bots, their chats, the workers each chat started and the items linked to them.
// Every join is by id (session, pane, Dispatch, follow-up chain), never by title.
import { ORCA_SESSION_ADDRESS_PREFIX } from '../agent-session/identity/orca-session-address-prefix'
import type { BotItemStatus } from './bot-items'

export const BOT_TREE_FINISHED_SHOWN = 2

export type BotTreeProblem =
  /** The chat that started the work, or that holds the item, is not among the bot's chats. */
  | 'origin-chat-missing'
  /** The Dispatch names no creator chat at all. */
  | 'origin-unknown'
  /** The Dispatch has no worker record on this host. */
  | 'worker-record-missing'
  /** A local workspace id that no local workspace has. */
  | 'workspace-not-found'
  /** An item links a Dispatch that does not exist. */
  | 'item-link-broken'

export type BotTreePullRequest = {
  number: number
  url: string | null
  /** From this host's PR cache; null when only the workspace's linked number is known. */
  state: string | null
}

export type BotTreeObservedCwd = { state: 'observed'; path: string } | { state: 'unknown' }

export type BotTreeChoice = { agent: string | null; model: string | null; effort: string | null }

export type BotTreeWorkerState =
  | 'running'
  | 'needs-you'
  | 'asking-bot'
  | 'unreachable'
  | 'done'
  | 'failed'
  | 'stopped'
  | 'unknown'

export type BotTreeItem = {
  id: string
  number: number
  title: string
  status: BotItemStatus
  chatId: string
  prs: BotTreePullRequest[]
  dispatchIds: string[]
  problems: BotTreeProblem[]
}

export type BotTreeWorker = BotTreeChoice & {
  /** Its chat session, else its terminal pane; a Dispatch id only when it has neither. */
  workerId: string
  sessionId: string | null
  paneKey: string | null
  /** The newest Dispatch, whose state the row shows. */
  dispatchId: string | null
  /** Every Dispatch of this worker, oldest first. */
  dispatchIds: string[]
  runId: string | null
  taskId: string | null
  /** The worker's own name (chat name or tab rename); null when it has none. Names can repeat. */
  workerName: string | null
  /** The latest assignment's Task title. */
  title: string
  state: BotTreeWorkerState
  /** What the worker last recorded with `task-update --note` on its latest Dispatch. */
  progressNote?: string
  note?: 'handed-over' | 'from-closed-chat' | 'automation-terminal'
  /** The worker that started this one, when a worker did. */
  startedByWorkerId?: string
  startedAt: number | null
  settledAt: number | null
  /** The execution host id: `local`, `ssh:<id>`, or `runtime:<id>` for a paired server. */
  hostId: string | null
  worktreeId: string | null
  /** The assigned workspace's path, not where the agent is now. */
  workspacePath: string | null
  branch: string | null
  observedCwd: BotTreeObservedCwd
  prs: BotTreePullRequest[]
  itemIds: string[]
  problems: BotTreeProblem[]
}

export type BotTreeChat = BotTreeChoice & {
  /** The chat's session id; empty for a Home Chat not started yet, `unknown` for no creator. */
  chatId: string
  liveSessionId?: string
  title: string
  origin: string
  /** `not-listed`: the chat exists, but is not one of this bot's listed chats. */
  state: 'replying' | 'needs-you' | 'idle' | 'closed' | 'missing' | 'not-listed'
  lastActiveAt: number
  itemIds: string[]
  workers: BotTreeWorker[]
  /** Finished workers left out without --full. */
  finishedHidden: number
  problems: BotTreeProblem[]
}

export type BotTreeBot = BotTreeChoice & {
  id: string
  name: string
  paused: boolean
  folderWorkspaceId: string
  homePath: string | null
  /** True for the bot whose chat ran the command. */
  current: boolean
  chats: BotTreeChat[]
  items: BotTreeItem[]
  /** The host could not read this bot's items, so none are listed. */
  itemsUnavailable?: true
}

export type BotTreeResult = {
  /** The host that answered: every `local` id below is relative to it. */
  hostName: string
  generatedAt: number
  bots: BotTreeBot[]
}

export type BotTreeFilter = { active?: boolean; orphans?: boolean }

export type BotTreeDispatchIdentity = {
  id: string
  /** The first Dispatch of its follow-up chain. */
  chainRootId: string
  sessionId: string | null
  paneKey: string | null
  createdAt: number
  settled: boolean
}

export type BotTreeWorkerGroup<T extends BotTreeDispatchIdentity> = {
  /** The latest chat session, else terminal pane; a Dispatch id only when it has neither. */
  workerId: string
  /** Oldest first. */
  dispatches: T[]
}

/** One group per worker: follow-up chains, and Dispatches to the same chat session or pane, merge.
 *  Workers that only share a workspace stay apart. */
export function groupBotTreeWorkers<T extends BotTreeDispatchIdentity>(
  dispatches: readonly T[]
): BotTreeWorkerGroup<T>[] {
  const parent = new Map<string, string>()
  const find = (key: string): string => {
    let root = key
    while (parent.has(root)) {
      root = parent.get(root)!
    }
    if (root !== key) {
      parent.set(key, root)
    }
    return root
  }
  const keysOf = (entry: T): string[] => [
    `d:${entry.chainRootId}`,
    ...(entry.sessionId ? [`s:${entry.sessionId}`] : []),
    ...(entry.paneKey ? [`p:${entry.paneKey}`] : [])
  ]
  for (const entry of dispatches) {
    const [first, ...rest] = keysOf(entry)
    for (const key of rest) {
      const a = find(first!)
      const b = find(key)
      if (a !== b) {
        parent.set(b, a)
      }
    }
  }
  const groups = new Map<string, T[]>()
  for (const entry of dispatches) {
    const root = find(`d:${entry.chainRootId}`)
    groups.set(root, [...(groups.get(root) ?? []), entry])
  }
  return [...groups.values()].map((members) => {
    const sorted = members.toSorted((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))
    const session = sorted.findLast((entry) => entry.sessionId)?.sessionId
    const pane = sorted.findLast((entry) => entry.paneKey)?.paneKey
    const workerId = session
      ? `${ORCA_SESSION_ADDRESS_PREFIX}${session}`
      : (pane ?? sorted[0]!.chainRootId)
    return { workerId, dispatches: sorted }
  })
}

export function botTreeWorkerIsActive(worker: Pick<BotTreeWorker, 'state'>): boolean {
  return ['running', 'needs-you', 'asking-bot', 'unreachable'].includes(worker.state)
}

/** Applies --active and --orphans, keeping the parents of what they keep. */
export function filterBotTree(tree: BotTreeResult, filter: BotTreeFilter): BotTreeResult {
  if (!filter.active && !filter.orphans) {
    return tree
  }
  // A worker may link an item listed under another bot; only an item its own list drops goes.
  const listed = new Set(tree.bots.flatMap((bot) => bot.items.map((item) => item.id)))
  const stillListed = new Set<string>()
  const bots = tree.bots.flatMap((bot): BotTreeBot[] => {
    let items = bot.items
    let chats = bot.chats
    // Items that wait on someone stay, and so do their idle chats.
    const waiting = new Set(
      items
        .filter((item) => item.status === 'waiting' || item.status === 'needs_you')
        .map((item) => item.id)
    )
    if (filter.active) {
      chats = chats.flatMap((chat) => {
        const workers = chat.workers.filter(botTreeWorkerIsActive)
        return workers.length > 0 ||
          chat.state === 'replying' ||
          chat.state === 'needs-you' ||
          chat.itemIds.some((id) => waiting.has(id))
          ? [{ ...chat, workers, finishedHidden: 0 }]
          : []
      })
      items = items.filter((item) => item.status !== 'done' && item.status !== 'canceled')
    }
    const broken = new Set(items.filter((item) => item.problems.length > 0).map((item) => item.id))
    if (filter.orphans) {
      chats = chats.flatMap((chat) => {
        const workers = chat.workers.filter((worker) => worker.problems.length > 0)
        return workers.length > 0 ||
          chat.problems.length > 0 ||
          chat.itemIds.some((id) => broken.has(id))
          ? [{ ...chat, workers, finishedHidden: 0 }]
          : []
      })
    }
    // A kept worker keeps its Items, healthy or not.
    const shown = new Set([
      ...chats.flatMap((chat) => chat.workers.flatMap((worker) => worker.itemIds)),
      ...(filter.orphans ? broken : [...waiting, ...chats.flatMap((chat) => chat.itemIds)])
    ])
    const kept = items.filter((item) => shown.has(item.id))
    for (const item of kept) {
      stillListed.add(item.id)
    }
    // A bot whose items could not be read was only partly checked, so it stays.
    return chats.length > 0 || kept.length > 0 || bot.itemsUnavailable
      ? [{ ...bot, chats, items: kept }]
      : []
  })
  const survives = (id: string) => stillListed.has(id) || !listed.has(id)
  return {
    ...tree,
    bots: bots.map((bot) => ({
      ...bot,
      chats: bot.chats.map((chat) => ({
        ...chat,
        itemIds: chat.itemIds.filter(survives),
        workers: chat.workers.map((worker) => ({
          ...worker,
          itemIds: worker.itemIds.filter(survives)
        }))
      }))
    }))
  }
}
