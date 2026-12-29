/** Derive types, client enums and normalizers from menu-order values so additions cannot drift. */
export const THREAD_READ_FILTER_VALUES = ['all', 'unread'] as const
export const ACTIVITY_GROUP_BY_VALUES = ['none', 'status', 'project', 'worktree', 'agent'] as const
export const ACTIVITY_INBOX_STATUS_FILTER_VALUES = ['all', 'attention', 'done', 'failed'] as const
export const ACTIVITY_INBOX_GROUP_BY_VALUES = ['none', 'project', 'session', 'day'] as const
export const ACTIVITY_SOURCE_LEVELS = ['group', 'project', 'workspace', 'session'] as const
export const ACTIVITY_INBOX_VIEW_VALUES = ['all', 'messages', 'notifications'] as const

export type ThreadReadFilter = (typeof THREAD_READ_FILTER_VALUES)[number]
export type ActivityGroupBy = (typeof ACTIVITY_GROUP_BY_VALUES)[number]
export type ActivityInboxStatusFilter = (typeof ACTIVITY_INBOX_STATUS_FILTER_VALUES)[number]
export type ActivityInboxGroupBy = (typeof ACTIVITY_INBOX_GROUP_BY_VALUES)[number]
export type ActivitySourceLevel = (typeof ACTIVITY_SOURCE_LEVELS)[number]

export type ActivityInboxView = (typeof ACTIVITY_INBOX_VIEW_VALUES)[number]

export const DEFAULT_AGENTS_READ_FILTER: ThreadReadFilter = 'unread'
export const DEFAULT_AGENTS_GROUP_BY: ActivityGroupBy = 'status'
export const DEFAULT_ACTIVITY_INBOX_STATUS_FILTER: ActivityInboxStatusFilter = 'all'
export const DEFAULT_ACTIVITY_INBOX_GROUP_BY: ActivityInboxGroupBy = 'none'
export const DEFAULT_ACTIVITY_SOURCE_LEVEL: ActivitySourceLevel = 'session'
export const DEFAULT_ACTIVITY_INBOX_VIEW: ActivityInboxView = 'all'

export function normalizeThreadReadFilter(value: unknown): ThreadReadFilter {
  return isMember(THREAD_READ_FILTER_VALUES, value) ? value : DEFAULT_AGENTS_READ_FILTER
}

export function normalizeActivityGroupBy(value: unknown): ActivityGroupBy {
  return isMember(ACTIVITY_GROUP_BY_VALUES, value) ? value : DEFAULT_AGENTS_GROUP_BY
}

export function normalizeActivityInboxStatusFilter(value: unknown): ActivityInboxStatusFilter {
  return isMember(ACTIVITY_INBOX_STATUS_FILTER_VALUES, value)
    ? value
    : DEFAULT_ACTIVITY_INBOX_STATUS_FILTER
}

export function normalizeActivityInboxGroupBy(value: unknown): ActivityInboxGroupBy {
  return isMember(ACTIVITY_INBOX_GROUP_BY_VALUES, value) ? value : DEFAULT_ACTIVITY_INBOX_GROUP_BY
}

export function normalizeActivitySourceLevel(value: unknown): ActivitySourceLevel {
  return isMember(ACTIVITY_SOURCE_LEVELS, value) ? value : DEFAULT_ACTIVITY_SOURCE_LEVEL
}

export function normalizeActivityInboxView(value: unknown): ActivityInboxView {
  return isMember(ACTIVITY_INBOX_VIEW_VALUES, value) ? value : DEFAULT_ACTIVITY_INBOX_VIEW
}

function isMember<T extends string>(catalog: readonly T[], value: unknown): value is T {
  return typeof value === 'string' && (catalog as readonly string[]).includes(value)
}
