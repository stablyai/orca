// What a bot's worker lines are called: the worker's task, unless a person named the workspace.
import { LOCAL_EXECUTION_HOST_ID } from '../../execution-host/execution-host'
import { getRuntimePathBasename } from '../../file-access/cross-platform-path'
import type { Worktree } from '../../worktree/types'
import { clipActivityTitle } from './bot-activity-recorded-workers'
import type { BotWorkspaceTask } from '../chat-tree/bot-chat-tree'
import type { BotChatTreePlaced } from '../chat-tree/bot-chat-tree-model'
import { botDispatchHost, botWorkspaceHostKey } from '../workspaces/bot-workspace-chats'

const startOf = ({ startedAt, at }: BotChatTreePlaced['dispatch']): number => startedAt ?? at

/** A chat worker is its session, a terminal worker its pane; one on a paired server names neither. */
const workerKeyOf = (dispatch: BotChatTreePlaced['dispatch']): string =>
  dispatch.workerSessionId ?? dispatch.workerPaneKey ?? dispatch.id

/** Each workspace's task, keyed as `workspaceChatsByHost` is. `exists` answers for this host's own workspaces. */
export function botWorkspaceTasks(
  placed: readonly BotChatTreePlaced[],
  exists: (worktreeId: string) => boolean = () => true
): Record<string, BotWorkspaceTask> {
  type Titled = BotChatTreePlaced['dispatch'] & { title: string }
  const newest = new Map<string, Titled>()
  const firstOfWorker = new Map<string, Titled>()
  // Only a completion that started after a failure clears it; an open one always counts.
  const unfinishedUntil = new Map<string, number>()
  const completedFrom = new Map<string, number>()
  for (const { dispatch } of placed) {
    const { worktreeId, title } = dispatch
    if (!worktreeId) {
      continue
    }
    const host = botDispatchHost(dispatch)
    const key = botWorkspaceHostKey(host, worktreeId)
    const { settled, failed, stopped, at } = dispatch
    if (!settled || failed) {
      unfinishedUntil.set(key, Math.max(settled ? at : Infinity, unfinishedUntil.get(key) ?? 0))
    } else if (!stopped) {
      completedFrom.set(key, Math.max(startOf(dispatch), completedFrom.get(key) ?? 0))
    }
    if (!title) {
      continue
    }
    const task = { ...dispatch, title }
    const worker = workerKeyOf(task)
    const first = firstOfWorker.get(worker)
    if (!first || startOf(task) < startOf(first)) {
      firstOfWorker.set(worker, task)
    }
    const current = newest.get(key)
    if (
      current
        ? startOf(task) > startOf(current)
        : host !== LOCAL_EXECUTION_HOST_ID || exists(worktreeId)
    ) {
      newest.set(key, task)
    }
  }
  return Object.fromEntries(
    [...newest].map(([key, latest]) => {
      const { title } = firstOfWorker.get(workerKeyOf(latest)) ?? latest
      return [
        key,
        {
          title: clipActivityTitle(title),
          ...(latest.title === title ? {} : { latest: clipActivityTitle(latest.title) }),
          finished: (unfinishedUntil.get(key) ?? -1) < (completedFrom.get(key) ?? 0)
        }
      ]
    })
  )
}

export type BotWorkerTaskOf = (
  worktree: Pick<Worktree, 'id' | 'hostId'>
) => BotWorkspaceTask | undefined

/** Reads the host's tasks for the viewer's rows: `local` in them is the bot's host, not the viewer's. */
export function botWorkerTasks(
  tasks: Readonly<Record<string, BotWorkspaceTask>> | undefined,
  botHostId: string
): BotWorkerTaskOf {
  return ({ id, hostId = LOCAL_EXECUTION_HOST_ID }) => {
    if (!tasks || (hostId === LOCAL_EXECUTION_HOST_ID && hostId !== botHostId)) {
      return undefined
    }
    const key = botWorkspaceHostKey(hostId === botHostId ? LOCAL_EXECUTION_HOST_ID : hostId, id)
    return Object.hasOwn(tasks, key) ? tasks[key] : undefined
  }
}

type NamedWorktree = Pick<Worktree, 'displayName' | 'displayNameMode' | 'path' | 'branch'>

/** Agents name a workspace by its folder, so any other set name is a person's. */
export function isPersonNamedWorkspace(worktree: NamedWorktree): boolean {
  const name = worktree.displayName.trim()
  return (
    name !== '' &&
    worktree.displayNameMode !== 'automatic' &&
    name !== getRuntimePathBasename(worktree.path) &&
    name !== worktree.branch.replace(/^refs\/heads\//, '')
  )
}
