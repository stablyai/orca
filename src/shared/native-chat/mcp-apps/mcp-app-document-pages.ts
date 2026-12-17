import type { AgentSessionMcpAppDocumentResult } from '../../rpc-contract/structured-agent-session/structured-agent-session-mcp-app-params'
import { MCP_APP_MAX_HTML_BYTES, type McpAppSnapshot } from './native-chat-mcp-app'

// At most six JSON bytes per UTF-16 unit. A first page may also carry 3 MiB of tool data.
const PAGE_SIZE = 128 * 1024
export function mcpAppPageEnd(html: string, offset: number): number {
  let end = Math.min(html.length, offset + PAGE_SIZE)
  if (end < html.length && /[\uD800-\uDBFF]/.test(html.charAt(end - 1))) {
    end--
  }
  return end
}

export function mcpAppDocumentPage(
  snapshot: McpAppSnapshot,
  revision: string,
  offset: number
): AgentSessionMcpAppDocumentResult {
  const length = snapshot.html.length
  if (
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    offset >= length ||
    length > MCP_APP_MAX_HTML_BYTES
  ) {
    return { ok: false, reason: 'gone' }
  }
  // Match the range index, including page starts shifted by a surrogate pair.
  let start = 0
  while (start < offset) {
    start = mcpAppPageEnd(snapshot.html, start)
  }
  if (start !== offset) {
    return { ok: false, reason: 'gone' }
  }
  const html = snapshot.html.slice(offset, mcpAppPageEnd(snapshot.html, offset))
  return {
    ok: true,
    revision,
    htmlLength: length,
    snapshot: offset ? { html, input: null, result: null } : { ...snapshot, html }
  }
}

function fitsHtmlBudget(html: string): boolean {
  return (
    html.length <= MCP_APP_MAX_HTML_BYTES / 3 ||
    (html.length <= MCP_APP_MAX_HTML_BYTES &&
      new TextEncoder().encode(html).length <= MCP_APP_MAX_HTML_BYTES)
  )
}

export async function readMcpAppPages(
  revision: string | undefined,
  request: (params: {
    htmlOffset?: number
    revision?: string
  }) => Promise<AgentSessionMcpAppDocumentResult>
): Promise<McpAppSnapshot | null> {
  const first = await request(revision ? { htmlOffset: 0, revision } : {})
  if (!first.ok) {
    return null
  }
  if (first.htmlLength === undefined) {
    return revision === undefined && fitsHtmlBudget(first.snapshot.html) ? first.snapshot : null
  }
  const total = first.htmlLength
  let html = first.snapshot.html
  if (
    first.revision !== revision ||
    !revision ||
    !Number.isSafeInteger(total) ||
    total > MCP_APP_MAX_HTML_BYTES ||
    !html ||
    html.length > PAGE_SIZE ||
    html.length > total
  ) {
    return null
  }
  let remainingPages = Math.ceil(total / (PAGE_SIZE - 1))
  while (html.length < total) {
    if (--remainingPages < 0) {
      return null
    }
    const next = await request({ htmlOffset: html.length, revision })
    if (
      !next.ok ||
      next.revision !== revision ||
      next.htmlLength !== total ||
      !next.snapshot.html ||
      next.snapshot.html.length > PAGE_SIZE ||
      next.snapshot.html.length > total - html.length
    ) {
      return null
    }
    html += next.snapshot.html
  }
  return html.length === total && fitsHtmlBudget(html) ? { ...first.snapshot, html } : null
}
