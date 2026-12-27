import type { TaskViewPresetId } from '../ui-chrome/ui-chrome-types'

export const TASK_VIEW_PRESET_IDS = [
  'issues',
  'my-issues',
  'prs',
  'my-prs',
  'review',
  'all'
] as const satisfies readonly TaskViewPresetId[]

const TASK_VIEW_PRESET_ID_SET: ReadonlySet<string> = new Set(TASK_VIEW_PRESET_IDS)

/** Persisted settings and resume state are read from disk unvalidated. */
export function isTaskViewPresetId(value: unknown): value is TaskViewPresetId {
  return typeof value === 'string' && TASK_VIEW_PRESET_ID_SET.has(value)
}

/** Share preset queries across TaskPage fallbacks and openTaskPage prefetch so cache keys agree. */
export function getTaskPresetQuery(presetId: TaskViewPresetId | null): string {
  switch (presetId) {
    case 'all':
    case 'issues':
      return 'is:issue is:open'
    case 'my-issues':
      return 'assignee:@me is:issue is:open'
    case 'prs':
      return 'is:pr is:open'
    case 'my-prs':
      return 'author:@me is:pr is:open'
    case 'review':
      return 'review-requested:@me is:pr is:open'
    case null:
      return 'is:issue is:open'
  }
}
