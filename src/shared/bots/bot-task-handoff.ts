// The message a bot gets for a task sent from a tracker: its link and the user's note, never the
// tracker's own prose, which anyone outside could have written.
import type { TaskProvider } from '../work-items/task-providers'

type NumberedTask = { url: string; number: number }
type KeyedTask = { url: string; identifier: string }

export type BotTask =
  | ({ provider: 'github' } & NumberedTask)
  | ({ provider: 'gitlab'; kind: 'issue' | 'mr' } & NumberedTask)
  | ({ provider: 'linear' } & KeyedTask)
  | ({ provider: 'jira' } & KeyedTask)

export type BotTaskHandoff = { text: string; conversationName: string }

const TASK_IDENTIFIER = /^[A-Za-z][A-Za-z0-9_]*-\d+$/
// The project part of a numbered task's path, before the tracker's own route.
const PROJECT_PATH: Record<Extract<TaskProvider, 'github' | 'gitlab'>, RegExp> = {
  github: /^\/([^/]+\/[^/]+)\/(?:issues|pull)\//,
  gitlab: /^\/(.+?)\/(?:-\/)?(?:issues|merge_requests|work_items)\//
}

/** How the tracker writes the task: #123, !45 or ABC-123. */
export function botTaskReference(task: BotTask): string {
  if ('identifier' in task) {
    return task.identifier
  }
  return `${task.provider === 'gitlab' && task.kind === 'mr' ? '!' : '#'}${task.number}`
}

function taskUrl(raw: string): URL | null {
  const url = URL.canParse(raw) ? new URL(raw) : null
  const web = url?.protocol === 'https:' || url?.protocol === 'http:'
  return url && web && !url.username && !url.password ? url : null
}

/** Null for a task whose link or identifier can't be passed on safely. */
export function formatBotTaskHandoff(task: BotTask, note: string): BotTaskHandoff | null {
  const url = taskUrl(task.url)
  if (!url || ('identifier' in task && !TASK_IDENTIFIER.test(task.identifier))) {
    return null
  }
  const reference = botTaskReference(task)
  const project =
    'number' in task ? (PROJECT_PATH[task.provider].exec(url.pathname)?.[1] ?? '') : ''
  const link = task.provider === 'linear' ? `${reference} ${url.href}` : url.href
  const trimmed = note.trim()
  return {
    text: trimmed ? `${link}\n\n${trimmed}` : link,
    conversationName: `${project}${reference}`
  }
}
