/** MCP Apps (SEP-1865, specification 2026-01-26) as a host speaks it: names and the JSON-RPC envelope. */

export const MCP_APP_PROTOCOL_VERSION = '2026-01-26'
export const MCP_APP_UI_EXTENSION_ID = 'io.modelcontextprotocol/ui'
export const MCP_APP_VIEW_MIME_TYPE = 'text/html;profile=mcp-app'
export const MCP_APP_VIEW_URI_SCHEME = 'ui://'

export const MCP_APP_VIEW_URI_MAX_LENGTH = 2048
export const MCP_APP_NAME_MAX_LENGTH = 256
/** A view's message is bounded before anything reads into it. */
export const MCP_APP_VIEW_MESSAGE_MAX_CHARS = 1024 * 1024

export const MCP_APP_METHODS = {
  initialize: 'ui/initialize',
  initialized: 'ui/notifications/initialized',
  ping: 'ping',
  toolInput: 'ui/notifications/tool-input',
  toolResult: 'ui/notifications/tool-result',
  toolCancelled: 'ui/notifications/tool-cancelled',
  hostContextChanged: 'ui/notifications/host-context-changed',
  sizeChanged: 'ui/notifications/size-changed',
  resourceTeardown: 'ui/resource-teardown',
  openLink: 'ui/open-link',
  message: 'ui/message',
  updateModelContext: 'ui/update-model-context',
  requestDisplayMode: 'ui/request-display-mode',
  toolsCall: 'tools/call',
  resourcesRead: 'resources/read',
  log: 'notifications/message'
} as const

export const MCP_APP_ERROR = {
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internal: -32603,
  /** The specification's "implementation-defined" code for a host that declines. */
  declined: -32000
} as const

export type McpAppDisplayMode = 'inline' | 'fullscreen' | 'pip'

const DISPLAY_MODES: readonly McpAppDisplayMode[] = ['inline', 'fullscreen', 'pip']

export function isMcpAppDisplayMode(value: unknown): value is McpAppDisplayMode {
  return DISPLAY_MODES.some((mode) => mode === value)
}

export type McpAppJsonRpcId = string | number

export type McpAppJsonRpcError = { code: number; message: string }

/** A JSON-RPC 2.0 message the host posts to a view. */
export type McpAppHostMessage = {
  jsonrpc: '2.0'
  id?: McpAppJsonRpcId
  method?: string
  params?: unknown
  result?: unknown
  error?: McpAppJsonRpcError
}

export type McpAppViewMessage =
  | { kind: 'request'; id: McpAppJsonRpcId; method: string; params: unknown }
  | { kind: 'notification'; method: string; params: unknown }
  | { kind: 'response'; id: McpAppJsonRpcId; result?: unknown; error?: McpAppJsonRpcError }

export function isMcpAppRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isJsonRpcId(value: unknown): value is McpAppJsonRpcId {
  return (
    (typeof value === 'string' && value.length <= MCP_APP_NAME_MAX_LENGTH) ||
    (typeof value === 'number' && Number.isFinite(value))
  )
}

/** A JSON-RPC 2.0 message a view posted, or null for anything else. */
export function readMcpAppViewMessage(data: unknown): McpAppViewMessage | null {
  if (!isMcpAppRecord(data) || data.jsonrpc !== '2.0') {
    return null
  }
  const { id, method } = data
  if (typeof method === 'string') {
    if (method.length === 0 || method.length > MCP_APP_NAME_MAX_LENGTH) {
      return null
    }
    if (id === undefined) {
      return { kind: 'notification', method, params: data.params }
    }
    return isJsonRpcId(id) ? { kind: 'request', id, method, params: data.params } : null
  }
  if (!isJsonRpcId(id)) {
    return null
  }
  const { error } = data
  if (isMcpAppRecord(error)) {
    return {
      kind: 'response',
      id,
      error: {
        code: typeof error.code === 'number' ? error.code : MCP_APP_ERROR.internal,
        message: typeof error.message === 'string' ? error.message : ''
      }
    }
  }
  return { kind: 'response', id, result: data.result }
}

export function mcpAppRequest(
  id: McpAppJsonRpcId,
  method: string,
  params: unknown
): McpAppHostMessage {
  return { jsonrpc: '2.0', id, method, params }
}

export function mcpAppNotification(method: string, params: unknown): McpAppHostMessage {
  return { jsonrpc: '2.0', method, params }
}

export function mcpAppResult(id: McpAppJsonRpcId, result: unknown): McpAppHostMessage {
  return { jsonrpc: '2.0', id, result }
}

export function mcpAppError(id: McpAppJsonRpcId, code: number, message: string): McpAppHostMessage {
  return { jsonrpc: '2.0', id, error: { code, message } }
}

/** What a host handler throws to answer a view's request with a JSON-RPC error. */
export class McpAppHostError extends Error {
  constructor(
    message: string,
    readonly code: number = MCP_APP_ERROR.declined
  ) {
    super(message)
  }
}
