import type { NativeChatMessage } from '../native-chat-types'

/** Codex runs tools from a script (`exec`); each tool's own record carries an id of this form. */
export function isCodexScriptItemId(id: string): boolean {
  return id.startsWith('exec-')
}

const TOOL_REFERENCE = /\btools\b/g
const RECORDED_CALL = /\btools\.(?:exec_command|write_stdin|apply_patch)\(/g
const SCRIPT_COMPLETED = /^Script completed\nWall time [\d.]+ seconds\nOutput:\n/
/** What a finished command or a patch returns; a running command has a session id, not an exit code. */
const FINISHED_TOOL_RESULT =
  /^(?:\{\}|\{"chunk_id":"\w+","wall_time_seconds":[\d.e+-]+,"exit_code":-?\d+,.*\})$/

type OpenScript = { callId: string; row: number; calls: number; records: number[] }

// The transcript is prepared again on every update, but its rows keep their identity.
const callCounts = new WeakMap<NativeChatMessage, number>()
const resultCounts = new WeakMap<NativeChatMessage, number>()
const withoutOutput = new WeakMap<NativeChatMessage, NativeChatMessage>()

function cached<T>(
  cache: WeakMap<NativeChatMessage, T>,
  message: NativeChatMessage,
  read: () => T
): T {
  const known = cache.get(message)
  if (known !== undefined) {
    return known
  }
  const value = read()
  cache.set(message, value)
  return value
}

/**
 * Drops a script whose output is only the results of its recorded tools. Any other script stays,
 * and its commands then omit their raw output, which the script may have trimmed or held back.
 */
export function withoutRecordedCodexScripts(
  messages: readonly NativeChatMessage[]
): readonly NativeChatMessage[] {
  const dropped = new Set<number>()
  const withheld = new Set<number>()
  let open: OpenScript[] = []
  for (const [row, message] of messages.entries()) {
    const [block] = message.blocks
    if (isCodexScriptItemId(message.id)) {
      withheld.add(row)
      open.forEach((script) => script.records.push(row))
    } else if (block?.type === 'tool-call' && block.name === 'exec' && block.callId) {
      const { input } = block
      const calls = cached(callCounts, message, () => recordedCallCount(input))
      if (calls > 0) {
        open.push({ callId: block.callId, row, calls, records: [] })
      }
    } else if (block?.type === 'tool-result' && open.length > 0) {
      const script = open.find(({ callId }) => callId === block.callId)
      if (!script) {
        continue
      }
      open = open.filter((other) => other !== script)
      const { calls, records } = script
      if (
        records.length === calls &&
        cached(resultCounts, message, () => finishedResultCount(block.output)) === calls
      ) {
        dropped.add(script.row).add(row)
        records.forEach((record) => withheld.delete(record))
      }
    }
  }
  return dropped.size + withheld.size === 0
    ? messages
    : messages.flatMap((message, row) =>
        dropped.has(row) ? [] : withheld.has(row) ? withoutRawOutput(message) : message
      )
}

function withoutRawOutput(message: NativeChatMessage): NativeChatMessage {
  const [call] = message.blocks
  // A Diff's result is the edit itself.
  return message.blocks.length < 2 || (call?.type === 'tool-call' && call.name === 'Diff')
    ? message
    : cached(withoutOutput, message, () => ({
        ...message,
        blocks: message.blocks.filter((block) => block.type !== 'tool-result')
      }))
}

/** Zero when the script also uses another tool: then its row is the only trace of that result. */
function recordedCallCount(script: unknown): number {
  if (typeof script !== 'string') {
    return 0
  }
  const calls = script.match(RECORDED_CALL)?.length ?? 0
  return script.match(TOOL_REFERENCE)?.length === calls ? calls : 0
}

/** Zero when the script printed anything of its own or has not finished. */
function finishedResultCount(output: string): number {
  const header = SCRIPT_COMPLETED.exec(output)?.[0]
  if (header === undefined) {
    return 0
  }
  const lines = output.slice(header.length).split('\n').filter(Boolean)
  return lines.every((line) => FINISHED_TOOL_RESULT.test(line)) ? lines.length : 0
}
