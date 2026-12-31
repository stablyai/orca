// Pure JSON-RPC helpers for matching, normalizing, and sampling MCP `tools/list` messages.
import {
  isPlainSchemaObject,
  normalizeMcpToolsListResult,
  normalizeMcpToolsListResultAsync
} from './mcp-antigravity-schema'

const TOP_LEVEL_ID_RE = /(?:^|[{,])\s*"id"\s*:\s*(?:"((?:\\.|[^"\\])*)"|(-?\d+))(?=\s*[,}])/g

function matchesResponseEntry(
  entry: unknown,
  matchingIds: ReadonlySet<string | number> | undefined
): entry is Record<string, unknown> {
  if (
    !isPlainSchemaObject(entry) ||
    Object.hasOwn(entry, 'method') ||
    !Object.hasOwn(entry, 'result')
  ) {
    return false
  }
  if (matchingIds === undefined) {
    return true
  }
  const id = Object.hasOwn(entry, 'id') ? entry.id : undefined
  return (typeof id === 'string' || typeof id === 'number') && matchingIds.has(id)
}

/** Normalizes a JSON-RPC `tools/list` response message or batch; returns `message` unchanged if no edits apply. */
export function normalizeMcpToolsListMessage(
  message: unknown,
  matchingIds?: ReadonlySet<string | number>
): unknown {
  const apply = (entry: unknown): unknown => {
    if (!matchesResponseEntry(entry, matchingIds)) {
      return entry
    }
    const next = normalizeMcpToolsListResult(entry.result)
    return next === entry.result ? entry : { ...entry, result: next }
  }
  if (!Array.isArray(message)) {
    return apply(message)
  }
  let next: unknown[] | null = null
  for (let i = 0; i < message.length; i += 1) {
    const updated = apply(message[i])
    if (updated !== message[i]) {
      next ??= [...message]
      next[i] = updated
    }
  }
  return next ?? message
}

/** Cooperative async `tools/list` response normalizer for main-thread JSON and SSE relay paths. */
export async function normalizeMcpToolsListMessageAsync(
  message: unknown,
  matchingIds?: ReadonlySet<string | number>,
  signal?: AbortSignal
): Promise<unknown> {
  const apply = async (entry: unknown): Promise<unknown> => {
    if (!matchesResponseEntry(entry, matchingIds)) {
      return entry
    }
    const next = await normalizeMcpToolsListResultAsync(entry.result, signal)
    return next === entry.result ? entry : { ...entry, result: next }
  }
  if (!Array.isArray(message)) {
    return await apply(message)
  }
  let next: unknown[] | null = null
  for (let i = 0; i < message.length; i += 1) {
    const updated = await apply(message[i])
    if (updated !== message[i]) {
      next ??= [...message]
      next[i] = updated
    }
  }
  return next ?? message
}

export function toolsListRequestIds(payload: unknown): Set<string | number> {
  const ids = new Set<string | number>()
  for (const entry of Array.isArray(payload) ? payload : [payload]) {
    if (
      isPlainSchemaObject(entry) &&
      entry.method === 'tools/list' &&
      Object.hasOwn(entry, 'id') &&
      (typeof entry.id === 'string' || typeof entry.id === 'number')
    ) {
      ids.add(entry.id)
    }
  }
  return ids
}

/** Deletes and returns any pending response IDs answered by a JSON-RPC message or batch. */
export function takeMatchedResponseIds(
  payload: unknown,
  pendingIds: Set<string | number>
): Set<string | number> {
  const matched = new Set<string | number>()
  for (const entry of Array.isArray(payload) ? payload : [payload]) {
    if (
      isPlainSchemaObject(entry) &&
      !Object.hasOwn(entry, 'method') &&
      Object.hasOwn(entry, 'id')
    ) {
      const id = entry.id
      if ((typeof id === 'string' || typeof id === 'number') && pendingIds.delete(id)) {
        matched.add(id)
      }
    }
  }
  return matched
}

/** Retires only positively matched complete JSON-RPC `"id"` tokens from oversized head/tail samples. */
export function retireSampledRpcIds(
  samples: readonly string[],
  pendingIds: Set<string | number>
): void {
  if (pendingIds.size === 0) {
    return
  }
  for (const text of samples) {
    if (text.length === 0) {
      continue
    }
    TOP_LEVEL_ID_RE.lastIndex = 0
    for (let m = TOP_LEVEL_ID_RE.exec(text); m; m = TOP_LEVEL_ID_RE.exec(text)) {
      if (m[2] !== undefined) {
        pendingIds.delete(Number(m[2]))
      } else if (m[1] !== undefined) {
        try {
          const decoded: unknown = JSON.parse(`"${m[1]}"`)
          if (typeof decoded === 'string') {
            pendingIds.delete(decoded)
          }
        } catch {
          // Truncated string literal in bounded sample; leave pending.
        }
      }
    }
  }
}
