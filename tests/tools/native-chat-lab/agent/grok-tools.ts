import type { LabFailure, LabToolCall } from '../scenarios/lab-script.ts'
import type { JsonObject } from './json-lines.ts'
import { RpcError } from './json-rpc.ts'

export const GROK_FAILURES: Record<LabFailure, () => RpcError> = {
  overloaded: () => new RpcError(-32603, 'The model is overloaded.', { http_status: 529 }),
  'usage-limit': () =>
    new RpcError(-32603, 'Grok Build usage balance exhausted', { http_status: 402 }),
  'signed-out': () => new RpcError(-32000, 'Authentication required'),
  'context-full': () =>
    new RpcError(-32603, 'The conversation is longer than the context window.', {
      http_status: 400
    }),
  network: () => new RpcError(-32603, 'The connection to the model was lost.')
}

export function grokToolFacts(call: LabToolCall): {
  name: string
  kind: string
  title: string
  input: JsonObject
} {
  switch (call.tool) {
    case 'command':
      return {
        name: 'run_terminal_command',
        kind: 'execute',
        title: `Execute \`${call.command}\``,
        input: {
          command: call.command,
          ...(call.description ? { description: call.description } : {})
        }
      }
    case 'read':
      return {
        name: 'read_file',
        kind: 'read',
        title: call.path,
        input: { target_file: call.path }
      }
    case 'search':
      return { name: 'grep', kind: 'search', title: call.pattern, input: { pattern: call.pattern } }
    case 'web-search':
      return { name: 'web_search', kind: 'fetch', title: call.query, input: { query: call.query } }
    case 'mcp':
      return {
        name: `${call.server}__${call.name}`,
        kind: 'other',
        title: call.name,
        input: call.input
      }
    case 'edit':
      return {
        name: 'search_replace',
        kind: 'edit',
        title: `Edit ${call.path}`,
        input: { file_path: call.path, old_string: call.before, new_string: call.after }
      }
    case 'create':
      return {
        name: 'write',
        kind: 'edit',
        title: `Write ${call.path}`,
        input: { file_path: call.path, content: call.content }
      }
  }
}

export function grokToolContent(call: LabToolCall, output: string): JsonObject[] {
  switch (call.tool) {
    case 'edit':
      return [{ type: 'diff', path: call.path, oldText: call.before, newText: call.after }]
    case 'create':
      return [{ type: 'diff', path: call.path, oldText: null, newText: call.content }]
    case 'command':
    case 'read':
    case 'search':
    case 'web-search':
    case 'mcp':
      return output ? [{ type: 'content', content: { type: 'text', text: output } }] : []
  }
}
