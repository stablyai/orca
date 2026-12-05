/** What the chat's host keeps for a tool call that has a view, and what it hands to clients. */

import { isMcpAppRecord, MCP_APP_VIEW_MIME_TYPE } from './mcp-app-protocol'
import type { McpAppViewCsp } from './mcp-app-view-csp'

export const MCP_APP_VIEW_HTML_MAX_BYTES = 4 * 1024 * 1024
/** A reply to a remote client is bounded, so a client reads a large document in pages. */
export const MCP_APP_VIEW_HTML_PAGE_CHARS = 512 * 1024
export const MCP_APP_VIEW_RESULT_MAX_BYTES = 1024 * 1024
export const MCP_APP_VIEW_ARGUMENTS_MAX_BYTES = 256 * 1024
export const MCP_APP_VIEW_RECORDS_PER_SESSION = 200

/** The size of `text` in UTF-8, the unit the byte limits count in. */
export function mcpAppUtf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).byteLength
}

/** An MCP `CallToolResult` as a view receives it. */
export type McpAppToolResult = {
  content: unknown[]
  structuredContent?: unknown
  _meta?: unknown
  isError?: boolean
}

export type McpAppViewPermissions = {
  camera?: object
  microphone?: object
  geolocation?: object
  clipboardWrite?: object
}

export type McpAppViewDocument = {
  html: string
  csp?: McpAppViewCsp
  permissions?: McpAppViewPermissions
  prefersBorder?: boolean
}

export type McpAppToolDefinition = {
  name: string
  title?: string
  description?: string
  inputSchema?: unknown
}

export type McpAppViewRecord = {
  version: 1
  sessionId: string
  callId: string
  server: string
  tool: string
  resourceUri: string
  input: unknown
  /** Null while the tool runs. */
  result: McpAppToolResult | null
  /** The call ended without a result. */
  cancelled?: true
  /** The result was over the limit and is not kept. */
  resultTooLarge?: true
  toolDefinition?: McpAppToolDefinition
  /** Filled the first time the view is read. */
  document?: McpAppViewDocument
  savedAt: number
}

/** A view as a client reads it; `html` is the first page of `htmlLength` characters. */
export type AgentSessionMcpAppView = Pick<
  McpAppViewRecord,
  | 'server'
  | 'tool'
  | 'resourceUri'
  | 'input'
  | 'result'
  | 'cancelled'
  | 'resultTooLarge'
  | 'toolDefinition'
> &
  McpAppViewDocument & {
    htmlLength: number
    /** Whether the chat's agent can run a tool for the view right now. */
    canCallTools: boolean
    canReadResources: boolean
  }

export type AgentSessionMcpAppViewReadError =
  | 'session_not_found'
  | 'not_found'
  | 'not_running'
  | 'unsupported'
  | 'resource_unavailable'
  | 'too_large'

export type AgentSessionReadMcpAppViewResult =
  | { ok: true; view: AgentSessionMcpAppView }
  /** A later page of the document, asked for with `htmlOffset`. */
  | { ok: true; htmlPage: string }
  | { ok: false; error: AgentSessionMcpAppViewReadError }

export type AgentSessionMcpAppViewCallError =
  | 'session_not_found'
  | 'not_found'
  | 'not_running'
  | 'unsupported'
  | 'not_allowed'
  | 'refused'
  | 'failed'

export type AgentSessionCallMcpAppViewToolResult =
  | { ok: true; result: McpAppToolResult }
  | { ok: false; error: AgentSessionMcpAppViewCallError; message?: string }

export type AgentSessionReadMcpAppViewResourceResult =
  | { ok: true; contents: unknown[] }
  | { ok: false; error: AgentSessionMcpAppViewCallError; message?: string }

/** The model's text as one block, the way a view expects `content`. */
function contentBlocks(content: unknown): unknown[] {
  if (Array.isArray(content)) {
    return content
  }
  return typeof content === 'string' && content.length > 0 ? [{ type: 'text', text: content }] : []
}

/**
 * A tool result as an agent reported it, in the shape a view receives. Null unless the value holds
 * what only a full result has, so a plain text output never counts as one.
 */
export function readMcpAppToolResult(value: unknown): McpAppToolResult | null {
  if (!isMcpAppRecord(value)) {
    return null
  }
  const hasStructured = value.structuredContent !== undefined && value.structuredContent !== null
  const hasMeta = value._meta !== undefined && value._meta !== null
  if (!hasStructured && !hasMeta && !Array.isArray(value.content)) {
    return null
  }
  return {
    content: contentBlocks(value.content),
    ...(hasStructured ? { structuredContent: value.structuredContent } : {}),
    ...(hasMeta ? { _meta: value._meta } : {}),
    ...(value.isError === true ? { isError: true } : {})
  }
}

export function mcpAppToolErrorResult(message: string): McpAppToolResult {
  return { content: [{ type: 'text', text: message }], isError: true }
}

function decodeBase64Utf8(value: string): string | null {
  try {
    const binary = atob(value)
    const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0))
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return null
  }
}

function readPermissions(value: unknown): McpAppViewPermissions | undefined {
  if (!isMcpAppRecord(value)) {
    return undefined
  }
  const permissions: McpAppViewPermissions = {}
  for (const name of ['camera', 'microphone', 'geolocation', 'clipboardWrite'] as const) {
    if (isMcpAppRecord(value[name])) {
      permissions[name] = {}
    }
  }
  return Object.keys(permissions).length > 0 ? permissions : undefined
}

function stringList(value: unknown): string[] | undefined {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === 'string')
    : undefined
}

function readCsp(value: unknown): McpAppViewCsp | undefined {
  if (!isMcpAppRecord(value)) {
    return undefined
  }
  const csp: McpAppViewCsp = {}
  for (const name of [
    'connectDomains',
    'resourceDomains',
    'frameDomains',
    'baseUriDomains'
  ] as const) {
    const list = stringList(value[name])
    if (list) {
      csp[name] = list
    }
  }
  return csp
}

export type McpAppViewDocumentRead =
  | { ok: true; document: McpAppViewDocument }
  | { ok: false; error: 'resource_unavailable' | 'too_large' }

/** The view's document out of a `resources/read` result for its `ui://` URI. */
export function readMcpAppViewDocument(contents: unknown, uri: string): McpAppViewDocumentRead {
  const items = Array.isArray(contents) ? contents.filter(isMcpAppRecord) : []
  const item = items.find((entry) => entry.uri === uri) ?? items[0]
  if (!item || item.mimeType !== MCP_APP_VIEW_MIME_TYPE) {
    return { ok: false, error: 'resource_unavailable' }
  }
  const html =
    typeof item.text === 'string'
      ? item.text
      : typeof item.blob === 'string'
        ? decodeBase64Utf8(item.blob)
        : null
  if (html === null || html.length === 0) {
    return { ok: false, error: 'resource_unavailable' }
  }
  if (
    html.length > MCP_APP_VIEW_HTML_MAX_BYTES ||
    mcpAppUtf8ByteLength(html) > MCP_APP_VIEW_HTML_MAX_BYTES
  ) {
    return { ok: false, error: 'too_large' }
  }
  const ui = isMcpAppRecord(item._meta) ? item._meta.ui : undefined
  if (!isMcpAppRecord(ui)) {
    return { ok: true, document: { html } }
  }
  const csp = readCsp(ui.csp)
  const permissions = readPermissions(ui.permissions)
  return {
    ok: true,
    document: {
      html,
      ...(csp ? { csp } : {}),
      ...(permissions ? { permissions } : {}),
      ...(typeof ui.prefersBorder === 'boolean' ? { prefersBorder: ui.prefersBorder } : {})
    }
  }
}
