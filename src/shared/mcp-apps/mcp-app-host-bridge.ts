/** The host's side of the exchange with one view: who may send what, and when (specification 2026-01-26). */

import { changedMcpAppHostContext, type McpAppHostContext } from './mcp-app-host-context'
import {
  MCP_APP_ERROR,
  MCP_APP_METHODS,
  MCP_APP_PROTOCOL_VERSION,
  MCP_APP_VIEW_MESSAGE_MAX_CHARS,
  McpAppHostError,
  mcpAppError,
  mcpAppNotification,
  mcpAppRequest,
  mcpAppResult,
  readMcpAppViewMessage,
  type McpAppDisplayMode,
  type McpAppHostMessage,
  type McpAppJsonRpcId
} from './mcp-app-protocol'
import { createMcpAppViewActions, type McpAppHostHandlers } from './mcp-app-view-actions'
import type { McpAppToolResult } from './mcp-app-view-record'
import { readMcpAppViewDisplayModes, readMcpAppViewSize } from './mcp-app-view-requests'

export type McpAppHostBridgeOptions = {
  send: (message: McpAppHostMessage) => void
  hostInfo: { name: string; version: string }
  hostCapabilities: () => Record<string, unknown>
  hostContext: () => McpAppHostContext
  handlers: McpAppHostHandlers
  now?: () => number
}

export type McpAppHostBridge = {
  /** A message the view posted; anything that is not valid JSON-RPC is dropped. */
  receive: (data: unknown) => void
  setToolInput: (args: unknown) => void
  setToolResult: (result: McpAppToolResult) => void
  setToolCancelled: (reason: string) => void
  /** Sends the fields of the host context that changed since the view last saw it. */
  hostContextChanged: () => void
  /** Asks the view to wind down; resolves when it answers or after `timeoutMs`. */
  teardown: (reason: string, timeoutMs: number) => Promise<void>
  dispose: () => void
  isReady: () => boolean
  /** The display modes the view declared; null when it declared none. */
  viewDisplayModes: () => readonly McpAppDisplayMode[] | null
}

function tooLarge(data: unknown): boolean {
  try {
    return (JSON.stringify(data)?.length ?? 0) > MCP_APP_VIEW_MESSAGE_MAX_CHARS
  } catch {
    return true
  }
}

export function createMcpAppHostBridge(options: McpAppHostBridgeOptions): McpAppHostBridge {
  const { handlers } = options
  let phase: 'new' | 'initializing' | 'ready' | 'disposed' = 'new'
  let input: { arguments: unknown } | null = null
  let inputSent = false
  let outcome: { method: string; params: unknown } | null = null
  let outcomeSent = false
  let sentContext: McpAppHostContext = {}
  let viewModes: McpAppDisplayMode[] | null = null
  let nextRequestId = 1
  // Each load of the view's document is one generation; an answer belongs to the one that asked.
  let generation = 0
  const waiting = new Map<McpAppJsonRpcId, () => void>()
  const act = createMcpAppViewActions({
    handlers,
    now: options.now ?? Date.now,
    displayMode: () => sentContext.displayMode ?? 'inline',
    viewDisplayModes: () => viewModes
  })

  const send = (message: McpAppHostMessage): void => {
    if (phase !== 'disposed') {
      options.send(message)
    }
  }

  // The view is told its input once, and only then how the call ended.
  const flush = (): void => {
    if (phase !== 'ready') {
      return
    }
    if (input && !inputSent) {
      inputSent = true
      send(mcpAppNotification(MCP_APP_METHODS.toolInput, { arguments: input.arguments ?? {} }))
    }
    if (inputSent && outcome && !outcomeSent) {
      outcomeSent = true
      send(mcpAppNotification(outcome.method, outcome.params))
    }
  }

  const answer = async (id: McpAppJsonRpcId, run: () => unknown): Promise<void> => {
    const askedIn = generation
    const reply = (message: McpAppHostMessage): void => {
      if (askedIn === generation) {
        send(message)
      }
    }
    try {
      reply(mcpAppResult(id, await run()))
    } catch (error) {
      reply(
        error instanceof McpAppHostError
          ? mcpAppError(id, error.code, error.message)
          : mcpAppError(id, MCP_APP_ERROR.internal, 'The host could not complete the request.')
      )
    }
  }

  const initialize = (params: unknown): unknown => {
    // A second `ui/initialize` is the view's document loading again: the exchange starts over.
    phase = 'initializing'
    inputSent = false
    outcomeSent = false
    viewModes = readMcpAppViewDisplayModes(params)
    sentContext = options.hostContext()
    return {
      protocolVersion: MCP_APP_PROTOCOL_VERSION,
      hostInfo: options.hostInfo,
      hostCapabilities: options.hostCapabilities(),
      hostContext: sentContext
    }
  }

  const request = (id: McpAppJsonRpcId, method: string, params: unknown): void => {
    if (method === MCP_APP_METHODS.ping) {
      send(mcpAppResult(id, {}))
    } else if (method === MCP_APP_METHODS.initialize) {
      // A new document: answers still owed to the one before it are dropped.
      generation += 1
      void answer(id, () => initialize(params))
    } else if (phase === 'ready') {
      void answer(id, () => act(method, params))
    } else {
      send(mcpAppError(id, MCP_APP_ERROR.invalidRequest, 'The view is not initialized.'))
    }
  }

  const contextChanged = (): void => {
    if (phase !== 'ready') {
      return
    }
    const next = options.hostContext()
    const changed = changedMcpAppHostContext(sentContext, next)
    sentContext = next
    if (changed) {
      send(mcpAppNotification(MCP_APP_METHODS.hostContextChanged, changed))
    }
  }

  const notification = (method: string, params: unknown): void => {
    if (method === MCP_APP_METHODS.initialized) {
      if (phase === 'initializing') {
        phase = 'ready'
        flush()
        // A theme or size that changed while the view initialized reaches it now.
        contextChanged()
      }
    } else if (phase !== 'ready') {
      // A view that is not initialized has nothing to report.
    } else if (method === MCP_APP_METHODS.sizeChanged) {
      const size = readMcpAppViewSize(params)
      if (size) {
        handlers.sizeChanged?.(size)
      }
    } else if (method === MCP_APP_METHODS.log) {
      const record = typeof params === 'object' && params !== null ? params : {}
      const level = 'level' in record && typeof record.level === 'string' ? record.level : 'info'
      handlers.log?.(level, 'data' in record ? record.data : undefined)
    }
  }

  return {
    receive: (data) => {
      if (phase === 'disposed' || tooLarge(data)) {
        return
      }
      const read = readMcpAppViewMessage(data)
      if (read?.kind === 'request') {
        request(read.id, read.method, read.params)
      } else if (read?.kind === 'notification') {
        notification(read.method, read.params)
      } else if (read?.kind === 'response') {
        waiting.get(read.id)?.()
      }
    },
    setToolInput: (args) => {
      input ??= { arguments: args }
      flush()
    },
    setToolResult: (result) => {
      outcome ??= { method: MCP_APP_METHODS.toolResult, params: result }
      flush()
    },
    setToolCancelled: (reason) => {
      outcome ??= { method: MCP_APP_METHODS.toolCancelled, params: { reason } }
      flush()
    },
    hostContextChanged: () => contextChanged(),
    teardown: (reason, timeoutMs) => {
      if (phase !== 'ready') {
        return Promise.resolve()
      }
      const id = `orca-${nextRequestId++}`
      return new Promise<void>((resolve) => {
        const done = (): void => {
          clearTimeout(timer)
          waiting.delete(id)
          resolve()
        }
        const timer = setTimeout(done, timeoutMs)
        waiting.set(id, done)
        send(mcpAppRequest(id, MCP_APP_METHODS.resourceTeardown, { reason }))
      })
    },
    dispose: () => {
      phase = 'disposed'
      for (const settle of waiting.values()) {
        settle()
      }
    },
    isReady: () => phase === 'ready',
    viewDisplayModes: () => viewModes
  }
}
