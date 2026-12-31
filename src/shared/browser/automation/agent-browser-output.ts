import type {
  BrowserConsoleEntry,
  BrowserConsoleResult,
  BrowserNetworkEntry,
  BrowserNetworkLogResult
} from '../runtime/runtime-browser-contracts'

// Shapes agent-browser prints with `--json` for `console`, `errors`, `network requests` (0.27 and 0.41) and `drag`.
export type AgentBrowserConsoleOutput = { messages: { type: string; text: string }[] }
export type AgentBrowserErrorsOutput = { errors: { text: string }[] }
export type AgentBrowserNetworkOutput = {
  requests: {
    url: string
    method: string
    status?: number
    mimeType?: string
    timestamp?: number
  }[]
}
export type AgentBrowserDragOutput = { dragged: true; source: string; target: string }

function keepLast<T, U>(
  items: T[],
  limit: number | undefined,
  toEntry: (item: T) => U
): { entries: U[]; truncated: boolean } {
  const truncated = limit !== undefined && items.length > limit
  return {
    entries: (truncated ? items.slice(Math.ceil(items.length - limit)) : items).map(toEntry),
    truncated
  }
}

export function toBrowserConsoleResult(
  output: AgentBrowserConsoleOutput & Partial<AgentBrowserErrorsOutput>,
  limit: number | undefined
): BrowserConsoleResult {
  // Neither list has times: errors go first, and get at most half of `limit` unless messages leave room.
  const errors = keepLast(
    output.errors ?? [],
    limit && Math.max(limit - output.messages.length, Math.floor(limit / 2)),
    ({ text }): BrowserConsoleEntry => ({ level: 'error', text })
  )
  const messages = keepLast(
    output.messages,
    limit && limit - errors.entries.length,
    (m): BrowserConsoleEntry => ({ level: m.type, text: m.text })
  )
  return {
    entries: [...errors.entries, ...messages.entries],
    truncated: errors.truncated || messages.truncated
  }
}

export function toBrowserNetworkLogResult(
  output: AgentBrowserNetworkOutput,
  limit: number | undefined
): BrowserNetworkLogResult {
  return keepLast(output.requests, limit, (r): BrowserNetworkEntry => ({
    url: r.url,
    method: r.method,
    status: r.status,
    mimeType: r.mimeType,
    timestamp: r.timestamp
  }))
}
