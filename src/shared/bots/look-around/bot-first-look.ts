// What a new bot's first turn reads now, as its first screen says it: from its own tool calls,
// never from its words.
import type { NativeChatMessage } from '../../native-chat/native-chat-types'
import { pairToolBlocks } from '../../native-chat/tools/native-chat-tool-pairs'
import { nativeChatFullCommand } from '../../native-chat/tools/native-chat-tool-input-text'

export type FirstLookArea = 'projects' | 'github' | 'linear' | 'workspaces' | 'tools'

const MCP_CONFIG_FILE = /(^|[\\/])(\.claude\.json|\.mcp\.json|config\.toml)$/

function areaOfCommand(command: string): FirstLookArea | null {
  // Each segment of a chained command, without a leading `cd …` or env assignments.
  for (const segment of command.split(/&&|\|\||;/)) {
    const words = segment.trim().split(/\s+/)
    const at = words.findIndex((word) => !/^\w+=/.test(word))
    const [first, second, third] = words.slice(at)
    if (first === 'gh') {
      return 'github'
    }
    if ((first === 'claude' || first === 'codex') && second === 'mcp') {
      return 'tools'
    }
    if (first && /orca/i.test(first)) {
      if (second === 'repo' && third === 'list') {
        return 'projects'
      }
      if (second === 'linear') {
        return 'linear'
      }
      if (second === 'worktree' && third === 'ps') {
        return 'workspaces'
      }
    }
  }
  return null
}

function areaOf(call: { name: string; input: unknown }): FirstLookArea | null {
  const command = nativeChatFullCommand(call.input)
  if (command) {
    return areaOfCommand(command)
  }
  const path =
    call.input && typeof call.input === 'object' && 'file_path' in call.input
      ? call.input.file_path
      : null
  return typeof path === 'string' && MCP_CONFIG_FILE.test(path) ? 'tools' : null
}

/** The area a new bot's first turn reads right now; null between reads. */
export function firstLookArea(messages: readonly NativeChatMessage[]): FirstLookArea | null {
  const reading = pairToolBlocks(messages.flatMap((message) => message.blocks)).findLast(
    ({ call, result }) =>
      call && !result && call.state !== 'completed' && call.state !== 'failed' && areaOf(call)
  )
  return reading?.call ? areaOf(reading.call) : null
}
