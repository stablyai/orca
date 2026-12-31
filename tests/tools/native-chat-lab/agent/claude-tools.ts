import type { LabFailure, LabToolCall } from '../scenarios/lab-script.ts'
import type { JsonObject } from './json-lines.ts'
import { singleHunk } from './line-diff.ts'

export function claudeToolUse(call: LabToolCall): { name: string; input: JsonObject } {
  switch (call.tool) {
    case 'command':
      return {
        name: 'Bash',
        input: {
          command: call.command,
          ...(call.description ? { description: call.description } : {})
        }
      }
    case 'read':
      return { name: 'Read', input: { file_path: call.path } }
    case 'search':
      return { name: 'Grep', input: { pattern: call.pattern, output_mode: 'content' } }
    case 'web-search':
      return { name: 'WebSearch', input: { query: call.query } }
    case 'mcp':
      return { name: `mcp__${call.server}__${call.name}`, input: call.input }
    case 'edit':
      return {
        name: 'Edit',
        input: { file_path: call.path, old_string: call.before, new_string: call.after }
      }
    case 'create':
      return { name: 'Write', input: { file_path: call.path, content: call.content } }
  }
}

export function claudeToolPayload(call: LabToolCall, output: string): JsonObject | null {
  switch (call.tool) {
    case 'command':
      return { stdout: output, stderr: '', interrupted: false, isImage: false }
    case 'edit':
      return {
        filePath: call.path,
        oldString: call.before,
        newString: call.after,
        originalFile: call.before,
        structuredPatch: [singleHunk(call.before, call.after)]
      }
    case 'create':
      return {
        type: 'create',
        filePath: call.path,
        content: call.content,
        originalFile: null,
        structuredPatch: []
      }
    case 'read':
    case 'search':
    case 'web-search':
    case 'mcp':
      return null
  }
}

export const CLAUDE_FAILURES: Record<
  LabFailure,
  { text: string; status: number | null; error?: string; synthetic?: boolean }
> = {
  overloaded: { text: 'API Error: 529 Overloaded. Try again in a moment.', status: 529 },
  'usage-limit': {
    text: "You've hit your session limit · resets 3pm (America/New_York)",
    status: 429,
    error: 'rate_limit'
  },
  'signed-out': {
    text: 'Not logged in · Please run /login',
    status: null,
    error: 'authentication_failed',
    synthetic: true
  },
  'context-full': { text: 'Prompt is too long', status: 400, error: 'invalid_request' },
  network: { text: 'API Error: Connection error.', status: null }
}
