import type { NativeChatMessage } from '../native-chat-types'

/** Codex runs tools from a script (`exec`); each tool's own record carries an id of this form. */
export function isCodexScriptItemId(id: string): boolean {
  return id.startsWith('exec-')
}

const TOOL_REFERENCE = /\btools\b/g
const RECORDED_CALL = /\btools\.(?:exec_command|write_stdin|apply_patch|mcp__\w+)\(/g

type OpenScript = { callId: string; row: number; calls: number; recorded: number }

/** Drops a finished script once its tools have rows of their own; until then only it shows them. */
export function withoutRecordedCodexScripts(
  messages: readonly NativeChatMessage[]
): readonly NativeChatMessage[] {
  const dropped = new Set<number>()
  let open: OpenScript[] = []
  for (const [row, message] of messages.entries()) {
    const [block] = message.blocks
    if (isCodexScriptItemId(message.id)) {
      open.forEach((script) => (script.recorded += 1))
    } else if (block?.type === 'tool-call' && block.name === 'exec' && block.callId) {
      const calls = typeof block.input === 'string' ? recordedCallCount(block.input) : 0
      if (calls > 0) {
        open.push({ callId: block.callId, row, calls, recorded: 0 })
      }
    } else if (block?.type === 'tool-result' && open.length > 0) {
      const script = open.find(({ callId }) => callId === block.callId)
      open = open.filter((other) => other !== script)
      if (script && script.recorded >= script.calls && everyToolEnded(block.output)) {
        dropped.add(script.row).add(row)
      }
    }
  }
  return dropped.size > 0 ? messages.filter((_, row) => !dropped.has(row)) : messages
}

/** Zero when the script also uses a tool that leaves no record: then its row is the only trace. */
function recordedCallCount(script: string): number {
  const calls = script.match(RECORDED_CALL)?.length ?? 0
  return script.match(TOOL_REFERENCE)?.length === calls ? calls : 0
}

/** A session id in the output means a command is still running. */
function everyToolEnded(output: string): boolean {
  return output.startsWith('Script completed') && !output.includes('"session_id":')
}
