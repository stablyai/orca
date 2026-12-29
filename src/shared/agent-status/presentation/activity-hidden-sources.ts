import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../execution-host/execution-host'

const ACTIVITY_SOURCE_KINDS = ['group', 'repo', 'folder', 'workspace', 'bot', 'session'] as const
export type ActivitySourceKind = (typeof ACTIVITY_SOURCE_KINDS)[number]
export type ActivitySourceRef = { kind: ActivitySourceKind; id: string; hostId: ExecutionHostId }

const isActivitySourceKind = (value: string): value is ActivitySourceKind =>
  (ACTIVITY_SOURCE_KINDS as readonly string[]).includes(value)

export function formatActivitySourceKey(
  kind: ActivitySourceKind,
  id: string,
  hostId: ExecutionHostId = LOCAL_EXECUTION_HOST_ID
): string {
  return `${kind}:${hostId === LOCAL_EXECUTION_HOST_ID ? id : `${hostId}\0${id}`}`
}

export function activitySourceKindOf(key: string): ActivitySourceKind | null {
  const kind = key.slice(0, Math.max(key.indexOf(':'), 0))
  return isActivitySourceKind(kind) ? kind : null
}

export function parseActivitySourceKey(key: string): ActivitySourceRef | null {
  const kind = activitySourceKindOf(key)
  if (!kind) {
    return null
  }
  const hosted = key.slice(kind.length + 1)
  const nul = hosted.indexOf('\0')
  if (nul === -1) {
    return hosted ? { kind, id: hosted, hostId: LOCAL_EXECUTION_HOST_ID } : null
  }
  const hostId = parseExecutionHostId(hosted.slice(0, nul))?.id
  const id = hosted.slice(nul + 1)
  return hostId && id ? { kind, id, hostId } : null
}

const ACTIVITY_HIDDEN_SOURCES_LIMIT = 500

export function normalizeActivityHiddenSources(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return []
  }
  const keys = value.filter(
    (key): key is string => typeof key === 'string' && key !== '' && key.length <= 2048
  )
  return [...new Set(keys)].slice(-ACTIVITY_HIDDEN_SOURCES_LIMIT)
}

export function withActivitySourcesShown(
  hidden: readonly string[],
  keys: readonly string[],
  shown: boolean
): string[] {
  const rest = hidden.filter((held) => !keys.includes(held))
  return normalizeActivityHiddenSources(shown ? rest : [...rest, ...keys])
}
