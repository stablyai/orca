// Pure JSON-RPC helpers for matching, normalizing, and sampling MCP `tools/list` messages.
import {
  isPlainSchemaObject,
  normalizeMcpToolsListResult,
  normalizeMcpToolsListResultAsync
} from './mcp-antigravity-schema'

// Keep escapes and complete ID fields atomic so the same tokens work in either direction.
const SAMPLE_TOKEN_RE = /\\.|"id"\s*:\s*("(?:\\.|[^"\\])*"|-?\d+)(?=\s*[,}])|"method"\s*:|[{}"]/g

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

/** Walk from the intact edge: a tail sample can start inside a string or a nested object. */
function scanSample(text: string, fromEnd: boolean, pendingIds: Set<string | number>) {
  const tokens = [...text.matchAll(SAMPLE_TOKEN_RE)]
  if (fromEnd) {
    tokens.reverse()
  }
  const open = fromEnd ? '}' : '{'
  const close = fromEnd ? '{' : '}'
  let depth = 0
  let quoted = false
  let id: string | number | undefined
  let request = false
  for (const [token, rawId] of tokens) {
    if (token === '"') {
      quoted = !quoted
      continue
    }
    if (quoted) {
      continue
    }
    if (token === open) {
      depth++
    } else if (token === close) {
      depth--
      if (depth === 0) {
        if (id !== undefined && !request) {
          pendingIds.delete(id)
        }
        id = undefined
        request = false
      }
    } else if (depth === 1 && token.startsWith('"method"')) {
      request = true
    } else if (depth === 1 && rawId !== undefined) {
      try {
        id = JSON.parse(rawId)
      } catch {
        // Leave malformed IDs pending.
      }
    }
  }
  return { id, request }
}

export function retireSampledRpcIds(
  [head, tail]: readonly [string, string],
  pendingIds: Set<string | number>
): void {
  if (pendingIds.size === 0) {
    return
  }
  const first = scanSample(head, false, pendingIds)
  const last = scanSample(tail, true, pendingIds)
  // The two incomplete objects may be the same server request with a large params value.
  if (!first.request && !last.request) {
    for (const { id } of [first, last]) {
      if (id !== undefined) {
        pendingIds.delete(id)
      }
    }
  }
}
