import {
  NATIVE_CHAT_VISUAL_PROMPT_MAX_LENGTH,
  NATIVE_CHAT_VISUAL_PROMPT_METHOD
} from './native-chat-visual-frame-script'

export { NATIVE_CHAT_VISUAL_PROMPT_MAX_LENGTH }
const MAX_ID_LENGTH = 64
const MAX_TEXT_BLOCKS = 16
// One link or prompt per activation window, so one click or tap cannot act twice.
const ACTION_COOLDOWN_MS = 5_000
/** What a refused sendPrompt rejects with; the visual may show it. */
const REFUSALS = {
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
  /** The document's gesture key when a trusted press inside it made this request. */
  gesture: string | null
}

/** The gesture key a frame message carries, if any. */
export function readNativeChatVisualGesture(data: unknown): string | null {
  const gesture =
    typeof data === 'object' && data !== null && 'gesture' in data ? data.gesture : null
  return typeof gesture === 'string' && gesture.length <= MAX_ID_LENGTH ? gesture : null
}

export function readNativeChatVisualPromptRequest(
  data: unknown
): NativeChatVisualPromptRequest | null {
  if (typeof data !== 'object' || data === null) {
    return null
  }
  const id = 'id' in data ? data.id : undefined
  if (
    !('method' in data) ||
    data.method !== NATIVE_CHAT_VISUAL_PROMPT_METHOD ||
    !('jsonrpc' in data) ||
    data.jsonrpc !== '2.0' ||
    !(
      (typeof id === 'number' && Number.isSafeInteger(id)) ||
      (typeof id === 'string' && id.length <= MAX_ID_LENGTH)
    )
  ) {
    return null
  }
  const params = 'params' in data ? data.params : undefined
  return {
    kind: 'prompt',
    id,
    text: readUserText(params),
    gesture: readNativeChatVisualGesture(data)
  }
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
  // Sent as written; the trimmed copy only decides whether it is empty or a slash command.
  const text = texts.join('\n\n')
  const meaningful = text.trim()
  return meaningful.length > 0 &&
    text.length <= NATIVE_CHAT_VISUAL_PROMPT_MAX_LENGTH &&
    !meaningful.startsWith('/')
    ? text
    : null
}

/** Gates a visual's links and prompts on a press inside its frame, and answers each prompt on `channel`. */
export function createNativeChatVisualActionGate(channel: string, openLink: (url: string) => void) {
  let lastActionAt = -Infinity
  return (
    message:
      | NativeChatVisualPromptRequest
      | { kind: 'open-link'; url: string; gesture: string | null },
    host: {
      /** The frame's key came back and the browser saw input in that frame. */
      gestured: boolean
      send: ((text: string) => Promise<boolean>) | null | undefined
      /** Posts to the frame that asked, captured now so a later answer still finds it. */
      post: (reply: Record<string, unknown>) => void
    }
  ): void => {
    const now = performance.now()
    const rested = now - lastActionAt >= ACTION_COOLDOWN_MS
    if (message.kind === 'open-link') {
      if (host.gestured && rested) {
        lastActionAt = now
        openLink(message.url)
      }
      return
    }
    const reply = (error?: string): void =>
      host.post(nativeChatVisualPromptReply(message.id, channel, error))
    if (!host.send) {
      return reply(REFUSALS.unavailable)
    }
    if (message.text === null) {
      return reply(REFUSALS.invalid)
    }
    if (!host.gestured) {
      return reply(REFUSALS.noGesture)
    }
    if (!rested) {
      return reply(REFUSALS.tooSoon)
    }
    lastActionAt = now
    void host.send(message.text).then((sent) => reply(sent ? undefined : REFUSALS.refused))
  }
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
