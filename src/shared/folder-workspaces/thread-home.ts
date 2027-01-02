// A request to allocate a thread on its host, never a persisted project ID.
export const THREAD_HOME_REQUEST = 'orca:thread-home'

// Older profiles normalize unknown origins to manual but preserve group IDs.
export const THREAD_HOME_GROUP_PREFIX = 'thread-home-'

/** What a new thread's folder is called until its first message or the user names it. */
export const UNNAMED_THREAD_HOME = 'New thread'

export function isThreadHomeRequestOrGroup(id: string) {
  return id === THREAD_HOME_REQUEST || id.startsWith(THREAD_HOME_GROUP_PREFIX)
}

export function isThreadWorkspaceId(workspaceId: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(workspaceId)
}
