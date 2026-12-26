// Claude-family skill envelopes must resurface as user text or replies lose their prompt. Catalog commands remain noise,
// with local Ran /x feedback; ordinary non-catalog envelopes recover typed /name args.

import { getVerifiedNativeChatCommands } from '../../input/commands/native-chat-agent-profiles'
import { normalizeNativeChatUserText } from '../images/native-chat-image-transcript-markers'
import { isTextBlock, type NativeChatMessage } from '../../native-chat-types'

const CLAUDE_COMMANDS = new Set(
  getVerifiedNativeChatCommands('claude').map((command) => command.name)
)
const COMMAND_NAME = /<command-name>([\s\S]*?)<\/command-name>/
const COMMAND_ARGS = /<command-args>([\s\S]*?)<\/command-args>/

export type NativeChatCommandEnvelope = { name: string; args: string }

/** Parse only leading envelope tags so ordinary prompts/XML pastes remain literal. */
export function parseNativeChatCommandEnvelope(text: string): NativeChatCommandEnvelope | null {
  const trimmed = text.trimStart()
  // Lowercase only the head; tool output and pastes can be megabytes.
  if (trimmed.slice(0, 9).toLowerCase() !== '<command-') {
    return null
  }
  const name = COMMAND_NAME.exec(trimmed)?.[1]?.trim()
  if (!name) {
    return null
  }
  return { name, args: COMMAND_ARGS.exec(trimmed)?.[1]?.trim() ?? '' }
}

function shortenPluginSkillName(text: string): string {
  // Keep the namespace scan bounded for large pasted text.
  return text.startsWith('/') ? text.replace(/^\/[^\s/]{1,256}:(?=[^\s/:])/, '/') : text
}

// Phone drafts see raw transcript rows. Desktop echoes see the already shortened display row.
export function skillInvocationTexts(
  message: NativeChatMessage,
  text: string | null
): string[] | null {
  if (message.role !== 'user' || !text) {
    return null
  }
  const envelope =
    message.skillInvocation ??
    (message.source === 'transcript' && text.startsWith('<command-')
      ? parseNativeChatCommandEnvelope(text)
      : null)
  if (!envelope) {
    return null
  }
  const name = envelope.name.replace(/^\//, '')
  if (CLAUDE_COMMANDS.has(name)) {
    return null
  }
  const tail = normalizeNativeChatUserText(envelope.args)
  const token = `/${name}`
  const shortened = shortenPluginSkillName(token)
  const withArgs = (value: string) => (tail ? `${value} ${tail}` : value)
  // An unusual token can still have a shortened label. Only its original spelling is evidence.
  const valid = /^[^\s/:]+(?::[^\s/:]+)*$/.test(name)
  if (!valid && shortened === token) {
    return null
  }
  const spellings = [withArgs(token)]
  if (valid && shortened !== token) {
    spellings.push(withArgs(shortened))
  }
  if (!message.skillInvocation) {
    spellings.push(text)
  }
  return spellings
}

/** Restore skill /name args for visible user turns and optimistic-echo matching. Keep catalog command envelopes hidden behind local Ran markers. */
export function surfaceSkillInvocationUserTurns(
  messages: readonly NativeChatMessage[],
  catalogCommandNames: ReadonlySet<string>
): NativeChatMessage[] {
  let changed = false
  const out = messages.map((message) => {
    if (message.role !== 'user' || !message.blocks.every(isTextBlock)) {
      return message
    }
    const envelope = parseNativeChatCommandEnvelope(
      message.blocks.map((block) => block.text).join('\n')
    )
    if (!envelope || catalogCommandNames.has(envelope.name.replace(/^\//, ''))) {
      return message
    }
    const command = `/${envelope.name.replace(/^\//, '')}`
    const token = shortenPluginSkillName(command)
    changed = true
    return {
      ...message,
      ...(token !== command ? { skillInvocation: envelope } : {}),
      blocks: [{ type: 'text' as const, text: envelope.args ? `${token} ${envelope.args}` : token }]
    }
  })
  return changed ? out : (messages as NativeChatMessage[])
}
