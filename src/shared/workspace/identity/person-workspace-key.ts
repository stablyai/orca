// A teammate's own workspace in a shared agent's Home: one per (Home, person), kept on the agent's
// host and never sent to any client, which addresses the Home itself (`folder:<id>`).

export type PersonWorkspaceKey = `person:${string}`

export type PersonWorkspaceRef = { folderWorkspaceId: string; botId: string; accountId: string }

/** The account a teammate's window names to view the owner's own workspace in a Home (no Orca account
 *  id starts with `~`): the same view, the host's list in place of a teammate's. */
export const OWNER_VIEW_ACCOUNT = '~owner'

const PREFIX = 'person:'
const ENCODED_PART = /^(?:[\w.!~*'()-]|%[0-9A-Fa-f]{2})+$/

export function personWorkspaceKey(ref: PersonWorkspaceRef): PersonWorkspaceKey {
  const parts = [ref.folderWorkspaceId, ref.botId, ref.accountId].map(encodeURIComponent)
  return `${PREFIX}${parts.join(':')}`
}

export function parsePersonWorkspaceKey(value: string): PersonWorkspaceRef | null {
  if (!value.startsWith(PREFIX)) {
    return null
  }
  // Only what `personWorkspaceKey` writes: three URI-encoded parts, so no whitespace, newline or
  // `@` (a session id's separator) ever reads as one.
  const parts = value.slice(PREFIX.length).split(':')
  if (parts.length !== 3 || !parts.every((part) => ENCODED_PART.test(part))) {
    return null
  }
  try {
    const [folderWorkspaceId, botId, accountId] = parts.map(decodeURIComponent)
    return { folderWorkspaceId: folderWorkspaceId!, botId: botId!, accountId: accountId! }
  } catch {
    return null
  }
}

export function isPersonWorkspaceKey(
  value: string | null | undefined
): value is PersonWorkspaceKey {
  return typeof value === 'string' && parsePersonWorkspaceKey(value) !== null
}

/** The workspace whose folder a terminal or tab in `worktreeId` runs in: a person's workspace runs
 *  in its Home; every other workspace in itself. For folder, git and process reads alone; tabs,
 *  sessions, status and grouping key by `worktreeId` as it is. */
export function physicalWorkspaceOf(worktreeId: string): string {
  return (isPersonWorkspaceKey(worktreeId) && homeOfPersonWorkspace(worktreeId)) || worktreeId
}

/** The Home whose folder, files and git a person's workspace shows. */
export function homeOfPersonWorkspace(key: PersonWorkspaceKey): `folder:${string}` | null {
  const ref = parsePersonWorkspaceKey(key)
  return ref ? `folder:${ref.folderWorkspaceId}` : null
}
