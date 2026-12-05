import type { NativeChatBlock } from '../native-chat-types'

/**
 * A tool call whose result is drawn by its MCP App view. The view is what the call left on screen,
 * so its row stays drawn when the turn's other work folds away.
 */
export function isNativeChatMcpAppViewCall(block: NativeChatBlock): boolean {
  return block.type === 'tool-call' && block.mcpApp !== undefined && block.callId !== undefined
}
