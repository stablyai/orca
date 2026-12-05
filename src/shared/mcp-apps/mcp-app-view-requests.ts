/** Readers for the params of a view's requests: each returns null for what the host does not accept. */

import {
  isMcpAppDisplayMode,
  isMcpAppRecord,
  MCP_APP_NAME_MAX_LENGTH,
  MCP_APP_VIEW_URI_MAX_LENGTH,
  type McpAppDisplayMode
} from './mcp-app-protocol'
import { MCP_APP_VIEW_ARGUMENTS_MAX_BYTES, mcpAppUtf8ByteLength } from './mcp-app-view-record'

export const MCP_APP_VIEW_MESSAGE_TEXT_MAX_CHARS = 16 * 1024
export const MCP_APP_VIEW_MODEL_CONTEXT_MAX_CHARS = 64 * 1024

/** What a view hands to the model with `ui/update-model-context`. */
export type McpAppModelContext = { text: string; structuredContent?: Record<string, unknown> }

export type McpAppToolCallParams = { name: string; arguments?: Record<string, unknown> }

function serializedLength(value: unknown): number | null {
  try {
    return JSON.stringify(value)?.length ?? 0
  } catch {
    return null
  }
}

export function readMcpAppToolCallParams(params: unknown): McpAppToolCallParams | null {
  if (!isMcpAppRecord(params)) {
    return null
  }
  const { name } = params
  if (typeof name !== 'string' || name.length === 0 || name.length > MCP_APP_NAME_MAX_LENGTH) {
    return null
  }
  const args = params.arguments
  if (args === undefined || args === null) {
    return { name }
  }
  if (!isMcpAppRecord(args)) {
    return null
  }
  let bytes: number
  try {
    bytes = mcpAppUtf8ByteLength(JSON.stringify(args) ?? '')
  } catch {
    return null
  }
  return bytes <= MCP_APP_VIEW_ARGUMENTS_MAX_BYTES ? { name, arguments: args } : null
}

export function readMcpAppResourceUri(params: unknown): string | null {
  const uri = isMcpAppRecord(params) ? params.uri : undefined
  return typeof uri === 'string' && uri.length > 0 && uri.length <= MCP_APP_VIEW_URI_MAX_LENGTH
    ? uri
    : null
}

/** The text of content given as one block (the specification) or a list of blocks (the SDK). */
function blocksText(content: unknown): string | null {
  const blocks = Array.isArray(content) ? content : [content]
  const texts: string[] = []
  for (const block of blocks) {
    if (!isMcpAppRecord(block) || block.type !== 'text' || typeof block.text !== 'string') {
      return null
    }
    texts.push(block.text)
  }
  return texts.join('\n')
}

/** The text of a `ui/message`: only the user's role and only text reach the composer. */
export function readMcpAppMessageText(params: unknown): string | null {
  if (!isMcpAppRecord(params) || params.role !== 'user') {
    return null
  }
  const text = blocksText(params.content)?.trim()
  return text && text.length <= MCP_APP_VIEW_MESSAGE_TEXT_MAX_CHARS ? text : null
}

/** An update with no usable content clears the context, which is what an empty update means. */
export function readMcpAppModelContext(params: unknown): McpAppModelContext | null {
  if (!isMcpAppRecord(params)) {
    return null
  }
  const text = params.content === undefined ? '' : blocksText(params.content)
  if (text === null) {
    return null
  }
  const structured = isMcpAppRecord(params.structuredContent) ? params.structuredContent : undefined
  const length = text.length + (structured ? (serializedLength(structured) ?? Infinity) : 0)
  if (length > MCP_APP_VIEW_MODEL_CONTEXT_MAX_CHARS) {
    return null
  }
  return { text: text.trim(), ...(structured ? { structuredContent: structured } : {}) }
}

export function readMcpAppDisplayModeRequest(params: unknown): McpAppDisplayMode | null {
  const mode = isMcpAppRecord(params) ? params.mode : undefined
  return isMcpAppDisplayMode(mode) ? mode : null
}

function dimension(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined
}

export function readMcpAppViewSize(params: unknown): { width?: number; height?: number } | null {
  if (!isMcpAppRecord(params)) {
    return null
  }
  const width = dimension(params.width)
  const height = dimension(params.height)
  return width === undefined && height === undefined
    ? null
    : { ...(width ? { width } : {}), ...(height ? { height } : {}) }
}

/** The display modes a view declared at `ui/initialize`; null when it declared none. */
export function readMcpAppViewDisplayModes(params: unknown): McpAppDisplayMode[] | null {
  const capabilities = isMcpAppRecord(params) ? params.appCapabilities : undefined
  const modes = isMcpAppRecord(capabilities) ? capabilities.availableDisplayModes : undefined
  return Array.isArray(modes) ? modes.filter(isMcpAppDisplayMode) : null
}
