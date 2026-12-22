// The words a command's row says on every screen: what the agent said it was for, else what it runs.
import { ellipsizeCodeUnits, sliceAtCodeUnitLimit } from '../../text/surrogate-safe-text-slice'
import { nativeChatLooksLikeCommand, nativeChatTidyCommand } from './native-chat-tidy-command'
import {
  nativeChatFullCommand,
  nativeChatPlainCommandInput,
  nativeChatToolInputText
} from './native-chat-tool-input-text'
import { unwrapPowerShellCommand } from './native-chat-tool-preview-prefix'

/** More than the widest row shows; the row itself cuts the rest at its end. */
const MAX_ROW_TEXT_LENGTH = 400
/** What a narrow row still shows whole; a longer command must open. */
const MAX_UNCUT_ROW_LENGTH = 40
/** Enough to pass a long `cd` or variable without reading a script's whole body. */
const MAX_TIDIED_LENGTH = 4000

export type NativeChatCommandRow = {
  text: string
  /** `text` is the agent's description, not the command. */
  described: boolean
  /** The whole command. */
  command: string
  /** The command as written, for the row to open to; null when even a narrow row shows all of it. */
  detail: string | null
}

function rowText(text: string): string {
  return ellipsizeCodeUnits(text.replace(/\s+/g, ' ').trim(), MAX_ROW_TEXT_LENGTH)
}

/** The agent's own words for a shell call; null when it has none or they are the command itself. */
export function nativeChatCommandDescription(input: unknown): string | null {
  const description = nativeChatToolInputText(input, 'description')?.trim()
  return description && !nativeChatLooksLikeCommand(description) ? description : null
}

/** Null when the input names no command. */
export function nativeChatCommandRow(name: string, input: unknown): NativeChatCommandRow | null {
  const command = nativeChatFullCommand(input)
  if (command === null) {
    return null
  }
  const written = nativeChatPlainCommandInput(input)
  const detail = written?.trim() === command ? written : command
  const description = nativeChatCommandDescription(input)
  if (description !== null) {
    return { text: rowText(description), described: true, command, detail }
  }
  const script = name === 'shell' ? unwrapPowerShellCommand(command) : command
  const tidied = nativeChatTidyCommand(sliceAtCodeUnitLimit(script, MAX_TIDIED_LENGTH))
  const text = rowText(tidied)
  return {
    text,
    described: false,
    command,
    detail: text === command && text.length <= MAX_UNCUT_ROW_LENGTH ? null : detail
  }
}
