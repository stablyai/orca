import type { LabFailure, LabToolCall } from '../scenarios/lab-script.ts'
import type { JsonObject } from './json-lines.ts'
import type { ToolResult } from './lab-wire.ts'
import { unifiedDiff } from './line-diff.ts'

export const CODEX_FAILURES: Record<LabFailure, { message: string; codexErrorInfo: unknown }> = {
  overloaded: {
    message: 'The model is overloaded. Try again in a moment.',
    codexErrorInfo: 'serverOverloaded'
  },
  'usage-limit': {
    message: "You've hit your usage limit. Try again at 3:00 PM.",
    codexErrorInfo: 'usageLimitExceeded'
  },
  'signed-out': {
    message: 'Your session has ended. Please log out and sign in again.',
    codexErrorInfo: 'unauthorized'
  },
  'context-full': {
    message: 'Codex ran out of room in the context window of this model.',
    codexErrorInfo: 'contextWindowExceeded'
  },
  network: {
    message: 'stream disconnected before completion',
    codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: 502 } }
  }
}

export function codexToolItem(call: LabToolCall, workspace: string): JsonObject {
  const relative = (path: string): string => path.replace(`${workspace}/`, '')
  const command = (text: string, action: JsonObject): JsonObject => ({
    type: 'commandExecution',
    command: text,
    cwd: workspace,
    processId: null,
    source: 'agent',
    commandActions: [{ command: text, ...action }],
    aggregatedOutput: null,
    exitCode: null,
    durationMs: null
  })
  switch (call.tool) {
    case 'command':
      return command(call.command, { type: 'unknown' })
    case 'read':
      return command(`sed -n '1,200p' ${relative(call.path)}`, {
        type: 'read',
        name: call.path.split('/').at(-1),
        path: call.path
      })
    case 'search':
      return command(`rg -n ${call.pattern}`, { type: 'search', query: call.pattern, path: null })
    case 'web-search':
      return {
        type: 'webSearch',
        query: call.query,
        action: { type: 'search', query: call.query, queries: null }
      }
    case 'mcp':
      return {
        type: 'mcpToolCall',
        server: call.server,
        tool: call.name,
        arguments: call.input,
        result: null,
        error: null,
        durationMs: null
      }
    case 'edit':
      return {
        type: 'fileChange',
        changes: [
          {
            path: call.path,
            kind: { type: 'update', move_path: null },
            diff: unifiedDiff(call.before, call.after)
          }
        ]
      }
    case 'create':
      return {
        type: 'fileChange',
        changes: [{ path: call.path, kind: { type: 'add' }, diff: call.content }]
      }
  }
}

export function codexToolEnd(item: JsonObject, result: ToolResult, durationMs: number): JsonObject {
  const status = result.fails ? 'failed' : 'completed'
  switch (item.type) {
    case 'commandExecution':
      return { status, aggregatedOutput: result.output, exitCode: result.exitCode, durationMs }
    case 'mcpToolCall':
      return result.fails
        ? { status, error: { message: result.output }, durationMs }
        : { status, result: { content: [{ type: 'text', text: result.output }] }, durationMs }
    default:
      return { status }
  }
}
