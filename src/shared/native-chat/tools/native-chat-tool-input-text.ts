import { unwrapLoginShellCommand } from './native-chat-tool-preview-prefix'
import { normalizeToolInput } from './native-chat-tool-summary'

type NativeChatTextInputKey = 'command' | 'cmd' | 'description' | 'url'
type NativeChatTextInput = Partial<Record<NativeChatTextInputKey, unknown>>

function isNativeChatTextInput(value: unknown): value is NativeChatTextInput {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function nativeChatToolInputText(
  input: unknown,
  key: NativeChatTextInputKey
): string | null {
  let value = input
  if (typeof value === 'string') {
    const raw = value
    try {
      value = JSON.parse(value)
    } catch {
      return key === 'command' ? raw : null
    }
  }
  if (!isNativeChatTextInput(value)) {
    return null
  }
  const field = value[key]
  if (typeof field === 'string') {
    return field
  }
  return (key === 'command' || key === 'cmd') &&
    Array.isArray(field) &&
    field.every((part) => typeof part === 'string')
    ? field.join(' ')
    : null
}

export function nativeChatFullCommand(input: unknown): string | null {
  const command = nativeChatToolInputText(input, 'command') || nativeChatToolInputText(input, 'cmd')
  return command?.trim() ? unwrapLoginShellCommand(command).trim() : null
}

/** The command as written when it is a string, not argv; fields beside it (description, workdir) do not change it. */
export function nativeChatPlainCommandInput(input: unknown): string | null {
  const normalized = normalizeToolInput(input)
  if (typeof normalized === 'string') {
    return normalized
  }
  if (!isNativeChatTextInput(normalized)) {
    return null
  }
  const command = normalized.command ?? normalized.cmd
  return typeof command === 'string' ? command : null
}

/** The agent's own words for a command; null when there are none or they only repeat the command. */
export function nativeChatCommandDescription(input: unknown): string | null {
  const collapse = (text: string | null): string => (text ?? '').replace(/\s+/g, ' ').trim()
  const description = collapse(nativeChatToolInputText(input, 'description'))
  const words = description.replace(/^`+|`+$/g, '').trim()
  const written = nativeChatToolInputText(input, 'command') || nativeChatToolInputText(input, 'cmd')
  return words && words !== collapse(written) && words !== collapse(nativeChatFullCommand(input))
    ? description
    : null
}
