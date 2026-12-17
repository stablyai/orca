// Host-local tasks: a title-only to-do that agents and people share on one Orca host.
export const LOCAL_TASK_STATUSES = ['todo', 'in_progress', 'done', 'canceled'] as const

export type LocalTask = {
  id: string
  title: string
  note?: string
  status: (typeof LOCAL_TASK_STATUSES)[number]
  owner?: string
  project?: string
  createdBy?: string
  createdAt: string
  updatedAt: string
  cancelReason?: string
}

export const LOCAL_TASK_ID_PATTERN = /^T-[1-9]\d*$/

const now = (): string => new Date().toISOString()

// R2: only an unowned todo task can be taken; the loser learns who holds it.
export function claimLocalTask(task: LocalTask, owner: string): LocalTask {
  if (task.owner) {
    throw new Error(`${task.id} is already claimed by ${task.owner}`)
  }
  if (task.status !== 'todo') {
    throw new Error(`${task.id} is ${task.status}; only todo tasks can be claimed`)
  }
  return { ...task, owner, status: 'in_progress', updatedAt: now() }
}

// R3: the owner releases; --force recovers a task left by an agent that stopped.
export function releaseLocalTask(
  task: LocalTask,
  as: string | undefined,
  force: boolean
): LocalTask {
  if (task.status !== 'in_progress') {
    throw new Error(`${task.id} is ${task.status}; only in_progress tasks can be released`)
  }
  if (!force && task.owner !== as) {
    throw new Error(`${task.id} is claimed by ${task.owner}; pass --as ${task.owner} or --force`)
  }
  const { owner: _owner, ...rest } = task
  return { ...rest, status: 'todo', updatedAt: now() }
}

// R4: closing works from any status and keeps the task readable.
export function closeLocalTask(
  task: LocalTask,
  status: 'done' | 'canceled',
  reason?: string
): LocalTask {
  const { cancelReason: _previous, ...rest } = task
  return {
    ...rest,
    status,
    ...(status === 'canceled' && reason ? { cancelReason: reason } : {}),
    updatedAt: now()
  }
}
