import { NATIVE_CHAT_VISUAL_PROMPT_METHOD } from './native-chat-visual-frame-script'

export const NATIVE_CHAT_VISUAL_PROMPT_MAX_LENGTH = 4000
const MAX_TEXT_BLOCKS = 16
/** What a refused sendPrompt rejects with; the visual may show it. */
export const NATIVE_CHAT_VISUAL_PROMPT_REFUSALS = {
  unavailable: 'Follow-up messages are not available here',
  noGesture: 'Follow-up messages need a click or key press in the visual first',
  tooSoon: 'Wait a few seconds before sending another follow-up',
  invalid: `The message must be 1 to ${NATIVE_CHAT_VISUAL_PROMPT_MAX_LENGTH} characters of text, not a / command`,
  refused: 'The chat did not take the message'
} as const
/** A visual's `ui/message` request; `text` is null when it is malformed, too long or a / command. */
export type NativeChatVisualPromptRequest = {
  kind: 'prompt'
  id: number | string
  text: string | null
}

export function readNativeChatVisualPromptRequest(
  data: object
): NativeChatVisualPromptRequest | null {
  const id = 'id' in data ? data.id : undefined
  if (
    !('method' in data) ||
    data.method !== NATIVE_CHAT_VISUAL_PROMPT_METHOD ||
    !('jsonrpc' in data) ||
    data.jsonrpc !== '2.0' ||
    !((typeof id === 'number' && Number.isSafeInteger(id)) || typeof id === 'string')
  ) {
    return null
  }
  const params = 'params' in data ? data.params : undefined
  return { kind: 'prompt', id, text: readUserText(params) }
}

// MCP Apps' SDK sends a list of content blocks; its spec text shows a single one.
function readUserText(params: unknown): string | null {
  if (typeof params !== 'object' || params === null || !('role' in params)) {
    return null
  }
  if (params.role !== 'user' || !('content' in params)) {
    return null
  }
  const blocks = Array.isArray(params.content) ? params.content : [params.content]
  if (blocks.length > MAX_TEXT_BLOCKS) {
    return null
  }
  const texts: string[] = []
  let length = 0
  for (const block of blocks) {
    if (typeof block !== 'object' || block === null || !('type' in block) || !('text' in block)) {
      return null
    }
    if (block.type !== 'text' || typeof block.text !== 'string') {
      return null
    }
    // Refuse oversized input before joining it.
    length += block.text.length
    if (length > NATIVE_CHAT_VISUAL_PROMPT_MAX_LENGTH) {
      return null
    }
    texts.push(block.text)
  }
  const text = texts.join('\n\n').trim()
  // A visual speaks as the user but never runs the chat's slash commands.
  return text.length > 0 &&
    text.length <= NATIVE_CHAT_VISUAL_PROMPT_MAX_LENGTH &&
    !text.startsWith('/')
    ? text
    : null
}

/** The JSON-RPC answer to a visual's `ui/message`; an error rejects its sendPrompt with `error`. */
export function nativeChatVisualPromptReply(
  id: number | string,
  channel: string,
  error?: string
): Record<string, unknown> {
  return error === undefined
    ? { jsonrpc: '2.0', id, channel, result: {} }
    : { jsonrpc: '2.0', id, channel, error: { code: -32000, message: error } }
}
