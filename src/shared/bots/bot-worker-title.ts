// What a bot's worker lines are called: the worker's task, unless a person named the workspace.
import { LOCAL_EXECUTION_HOST_ID } from '../execution-host/execution-host'
import { getRuntimePathBasename } from '../file-access/cross-platform-path'
import type { OrchestrationSessionWorker } from '../orchestration-session-workers'
import type { Worktree } from '../worktree/types'
import { clipActivityTitle } from './bot-activity-recorded-workers'
import type { BotWorkspaceTask } from './bot-chat-tree'
import type { BotChatTreePlaced } from './bot-chat-tree-model'
import { botDispatchHost, botWorkspaceHostKey } from './bot-workspace-chats'

const startOf = ({ startedAt, at }: BotChatTreePlaced['dispatch']): number => startedAt ?? at

/** Each workspace's task, keyed as `workspaceChatsByHost` is. `exists` answers for this host's own workspaces. */
export function botWorkspaceTasks(
  placed: readonly BotChatTreePlaced[],
  workers?: ReadonlyMap<string, Pick<OrchestrationSessionWorker, 'hostEnvironmentId'>>,
  exists: (worktreeId: string) => boolean = () => true
): Record<string, BotWorkspaceTask> {
  const newest = new Map<string, BotChatTreePlaced['dispatch'] & { title: string }>()
  const firstOfWorker = new Map<string, string>()
  for (const { dispatch } of placed) {
    const { worktreeId, title, workerSessionId } = dispatch
    if (!worktreeId || !title) {
      continue
    }
    if (workerSessionId && !dispatch.reassigned) {
      firstOfWorker.set(workerSessionId, title)
    }
    const host = botDispatchHost(dispatch, workers)
    const key = botWorkspaceHostKey(host, worktreeId)
    const current = newest.get(key)
    if (
      current
        ? startOf(dispatch) > startOf(current)
        : host !== LOCAL_EXECUTION_HOST_ID || exists(worktreeId)
    ) {
      newest.set(key, { ...dispatch, title })
    }
  }
  return Object.fromEntries(
    [...newest].map(([key, { title, workerSessionId }]) => {
      const first = (workerSessionId && firstOfWorker.get(workerSessionId)) || title
      return [
        key,
        {
          title: clipActivityTitle(first),
          ...(first === title ? {} : { latest: clipActivityTitle(title) })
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
