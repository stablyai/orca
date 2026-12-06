/** What a view may ask of its host once it is initialized, and the limits on each ask. */

import {
  MCP_APP_ERROR,
  MCP_APP_METHODS,
  McpAppHostError,
  type McpAppDisplayMode
} from './mcp-app-protocol'
import { readMcpAppViewLink } from './mcp-app-view-document'
import type { McpAppToolResult } from './mcp-app-view-record'
import {
  readMcpAppDisplayModeRequest,
  readMcpAppMessageText,
  readMcpAppModelContext,
  readMcpAppResourceUri,
  readMcpAppToolCallParams,
  type McpAppModelContext
} from './mcp-app-view-requests'

export const MCP_APP_VIEW_MAX_TOOL_CALLS_IN_FLIGHT = 4
export const MCP_APP_VIEW_LINK_COOLDOWN_MS = 5_000
export const MCP_APP_VIEW_MESSAGE_COOLDOWN_MS = 2_000

/** A handler answers false, or throws, to decline; the view is then told the request failed. */
export type McpAppHostHandlers = {
  callTool?: (name: string, args: Record<string, unknown> | undefined) => Promise<McpAppToolResult>
  readResource?: (uri: string) => Promise<{ contents: unknown[] }>
  openLink?: (url: string) => boolean | Promise<boolean>
  message?: (text: string) => boolean | Promise<boolean>
  updateModelContext?: (context: McpAppModelContext) => boolean | Promise<boolean>
  /** Answers the display mode in effect after the request. */
  requestDisplayMode?: (mode: McpAppDisplayMode) => McpAppDisplayMode
  sizeChanged?: (size: { width?: number; height?: number }) => void
  log?: (level: string, data: unknown) => void
}

/** Runs one request of an initialized view; throws `McpAppHostError` for what the host refuses. */
export type McpAppViewActions = (method: string, params: unknown) => unknown

function invalid(): never {
  throw new McpAppHostError('Invalid params.', MCP_APP_ERROR.invalidParams)
}

function missing(): never {
  throw new McpAppHostError('Method not found.', MCP_APP_ERROR.methodNotFound)
}

// The SDK's views read a declined ask as a result that says so, not as a protocol error.
type McpAppViewAnswer = { isError?: true }

const DECLINED: McpAppViewAnswer = { isError: true }

async function accepted(ok: boolean | Promise<boolean>): Promise<McpAppViewAnswer> {
  return (await ok) === true ? {} : DECLINED
}

export function createMcpAppViewActions(options: {
  handlers: McpAppHostHandlers
  now: () => number
  displayMode: () => McpAppDisplayMode
  viewDisplayModes: () => readonly McpAppDisplayMode[] | null
}): McpAppViewActions {
  const { handlers, now } = options
  let toolCallsInFlight = 0
  let lastLinkAt = -Infinity
  let lastMessageAt = -Infinity

  const callTool = async (params: unknown): Promise<McpAppToolResult> => {
    const call = readMcpAppToolCallParams(params) ?? invalid()
    const run = handlers.callTool ?? missing()
    if (toolCallsInFlight >= MCP_APP_VIEW_MAX_TOOL_CALLS_IN_FLIGHT) {
      throw new McpAppHostError('Too many tool calls at once.')
    }
    toolCallsInFlight++
    try {
      return await run(call.name, call.arguments)
    } finally {
      toolCallsInFlight--
    }
  }

  const openLink = (params: unknown): McpAppViewAnswer | Promise<McpAppViewAnswer> => {
    const url =
      readMcpAppViewLink(typeof params === 'object' && params && 'url' in params && params.url) ??
      invalid()
    const open = handlers.openLink ?? missing()
    if (now() - lastLinkAt < MCP_APP_VIEW_LINK_COOLDOWN_MS) {
      return DECLINED
    }
    // Only a link that opened starts the wait, so a refused attempt cannot block a real press.
    const counted = (opened: boolean): boolean => {
      if (opened) {
        lastLinkAt = now()
      }
      return opened
    }
    const result = open(url)
    return accepted(result instanceof Promise ? result.then(counted) : counted(result))
  }

  const message = (params: unknown): McpAppViewAnswer | Promise<McpAppViewAnswer> => {
    const text = readMcpAppMessageText(params) ?? invalid()
    const deliver = handlers.message ?? missing()
    if (now() - lastMessageAt < MCP_APP_VIEW_MESSAGE_COOLDOWN_MS) {
      return DECLINED
    }
    lastMessageAt = now()
    return accepted(deliver(text))
  }

  const displayMode = (params: unknown): { mode: McpAppDisplayMode } => {
    const mode = readMcpAppDisplayModeRequest(params) ?? invalid()
    const declared = options.viewDisplayModes()
    // A view is never switched to a mode it did not declare.
    if ((declared && !declared.includes(mode)) || !handlers.requestDisplayMode) {
      return { mode: options.displayMode() }
    }
    return { mode: handlers.requestDisplayMode(mode) }
  }

  return (method, params) => {
    switch (method) {
      case MCP_APP_METHODS.toolsCall:
        return callTool(params)
      case MCP_APP_METHODS.resourcesRead:
        return (handlers.readResource ?? missing())(readMcpAppResourceUri(params) ?? invalid())
      case MCP_APP_METHODS.openLink:
        return openLink(params)
      case MCP_APP_METHODS.message:
        return message(params)
      case MCP_APP_METHODS.updateModelContext:
        return accepted(
          (handlers.updateModelContext ?? missing())(readMcpAppModelContext(params) ?? invalid())
        )
      case MCP_APP_METHODS.requestDisplayMode:
        return displayMode(params)
      default:
        return missing()
    }
  }
}
