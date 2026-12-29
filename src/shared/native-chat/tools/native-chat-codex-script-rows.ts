import type { AgentType } from '../../agent-status/contracts/agent-status-types'
import { resolveNativeChatTranscriptAgent } from '../native-chat-agent-support'
import type { NativeChatMessage } from '../native-chat-types'

/** Codex runs tools from a script (`exec`); each tool's own record carries an id of this form. */
export function isCodexScriptItemId(id: string): boolean {
  return id.startsWith('exec-')
}

const TOOL_REFERENCE = /\btools\b/g
const QUOTED = /"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/.source
const FIELD = String.raw`(?:\w+|${QUOTED})\s*:\s*(?:${QUOTED}|-?\d+(?:\.\d+)?|true|false|null)`
const ARGUMENT = String.raw`(?:[\w$]+|${QUOTED}|\{\s*${FIELD}(?:\s*,\s*${FIELD})*\s*\})`
const PRINTED_CALL = new RegExp(
  String.raw`\s*text\s*\(\s*await\s+tools\.(?:exec_command|write_stdin|apply_patch)\(\s*${ARGUMENT}\s*\)\s*\)\s*;?\s*`,
  'y'
)
const SCRIPT_COMPLETED = /^Script completed\nWall time [\d.]+ seconds\nOutput:\n/
/** What a finished command returns before its output; a running one has no exit code. */
const FINISHED_COMMAND =
  /^\{"chunk_id":"\w+","wall_time_seconds":[\d.e+-]+,"exit_code":-?\d+,(?:"original_token_count":\d+,)?"output":/
const PATCH_RESULT = '{}'

type OpenScript = { row: number; input: unknown; firstRecord: number }

// The transcript is prepared again on every update, but its rows keep their identity.
const callCounts = new WeakMap<NativeChatMessage, number>()
const printedResults = new WeakMap<
  NativeChatMessage,
  { records: readonly NativeChatMessage[]; matches: boolean }
>()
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
 * Drops a script that printed exactly the results its tools recorded. Any other script stays,
 * and its commands then omit their raw output, which the script may have trimmed or held back.
 */
export function withoutRecordedCodexScripts(
  messages: readonly NativeChatMessage[],
  agent: AgentType
): readonly NativeChatMessage[] {
  if (resolveNativeChatTranscriptAgent(agent) !== 'codex') {
    return messages
  }
  const dropped = new Set<number>()
  const withheld = new Set<number>()
  const recordRows: number[] = []
  const open = new Map<string, OpenScript>()
  let isolated: string | undefined
  for (const [row, message] of messages.entries()) {
    const [block] = message.blocks
    if (isCodexScriptItemId(message.id)) {
      withheld.add(row)
      recordRows.push(row)
    } else if (block?.type === 'tool-call' && block.name === 'exec' && block.callId) {
      isolated = open.size === 0 ? block.callId : undefined
      open.set(block.callId, { row, input: block.input, firstRecord: recordRows.length })
    } else if (block?.type === 'tool-result' && block.callId) {
      const script = open.get(block.callId)
      open.delete(block.callId)
      const recorded = script ? recordRows.length - script.firstRecord : 0
      if (!script || isolated !== block.callId || recorded === 0) {
        continue
      }
      const calls = cached(callCounts, messages[script.row], () => recordedCallCount(script.input))
      if (calls !== recorded) {
        continue
      }
      const rows = recordRows.slice(script.firstRecord)
      const records = rows.map((record) => messages[record])
      if (printedOnlyRecordedResults(message, block.output, records)) {
        dropped.add(script.row).add(row)
        rows.forEach((record) => withheld.delete(record))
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

/** Only a straight sequence of direct prints proves one invocation per call site. */
function recordedCallCount(script: unknown): number {
  if (typeof script !== 'string') {
    return 0
  }
  PRINTED_CALL.lastIndex = 0
  let calls = 0
  while (PRINTED_CALL.lastIndex < script.length) {
    if (!PRINTED_CALL.test(script)) {
      return 0
    }
    calls++
  }
  return script.match(TOOL_REFERENCE)?.length === calls ? calls : 0
}

/** Whether the script finished and printed each record's own result once, and nothing else. */
function printedOnlyRecordedResults(
  message: NativeChatMessage,
  output: string,
  records: readonly NativeChatMessage[]
): boolean {
  const known = printedResults.get(message)
  if (
    known?.records.length === records.length &&
    known.records.every((record, index) => record === records[index])
  ) {
    return known.matches
  }
  const matches = matchesRecordedResults(output, records)
  printedResults.set(message, { records, matches })
  return matches
}

function matchesRecordedResults(output: string, records: readonly NativeChatMessage[]): boolean {
  const header = SCRIPT_COMPLETED.exec(output)?.[0]
  if (header === undefined) {
    return false
  }
  const lines = output.slice(header.length).split('\n').filter(Boolean)
  if (lines.length !== records.length) {
    return false
  }
  const printed: string[] = []
  for (const line of lines) {
    const prefix = FINISHED_COMMAND.exec(line)?.[0]
    if (!prefix && line !== PATCH_RESULT) {
      return false
    }
    printed.push(prefix ? line.slice(prefix.length) : line)
  }
  // Commands run side by side can end in another order than the script printed them.
  const recorded = records.map(recordedResult).toSorted()
  return printed.toSorted().every((result, index) => result === recorded[index])
}

function recordedResult({ blocks }: NativeChatMessage): string {
  const [call] = blocks
  if (call?.type === 'tool-call' && call.name === 'Diff') {
    return PATCH_RESULT
  }
  const result = blocks.find((block) => block.type === 'tool-result')
  return `${JSON.stringify(result?.output ?? '')}}`
}
