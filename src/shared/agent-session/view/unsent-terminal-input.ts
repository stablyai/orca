import type { RuntimeTerminalRead } from '../../terminal/runtime/runtime-terminal-contracts'

/** What an agent's input line holds that no other place can take over: closing its terminal deletes it. */
export type UnsentTerminalLoss = 'picture' | 'paste' | 'picture-and-paste' | 'text'

export type UnsentTerminalInput = {
  words: string
  loss: UnsentTerminalLoss | null
  /** The line as read, or '' for nothing. */
  draft: string
}

// Claude and Codex stand labels in for these. A narrow terminal wraps one at its spaces.
const PICTURE_LABEL = /\[Image\s+#\d+\]/g
const PASTE_LABEL =
  /\[Pasted\s+(?:text\s+#\d+(?:\s+\+\d+\s+lines)?\]|Content\s+\d+\s+chars\](?:\s+#\d+)?)/g

export function parseUnsentTerminalInput(draft: string): UnsentTerminalInput {
  const withoutPictures = draft.replace(PICTURE_LABEL, '')
  const words = withoutPictures.replace(PASTE_LABEL, '')
  const picture = withoutPictures !== draft
  const paste = words !== withoutPictures
  return {
    words: words.trim(),
    loss: picture ? (paste ? 'picture-and-paste' : 'picture') : paste ? 'paste' : null,
    draft
  }
}

export type TerminalInputRead = Pick<RuntimeTerminalRead, 'draft' | 'composer' | 'source'> & {
  tail?: readonly string[]
}

/** Null when the host could not show the screen: that is not an empty line. A line it did not read
 *  whole, or an older host that does not say, may hold text nobody can name. */
export function readUnsentTerminalInput(
  read: TerminalInputRead | null | undefined
): UnsentTerminalInput | null {
  if (!read || read.source === 'screen-unavailable') {
    return null
  }
  const line = read.composer?.line ?? null
  return line === null
    ? { ...parseUnsentTerminalInput(read.draft ?? ''), loss: 'text' }
    : parseUnsentTerminalInput(line)
}

const wrappedAnywhere = (text: string): string => text.trim().replace(/\s+/g, ' ')

/** Whether both are the same text; agents break long lines at their spaces. */
export function isSameTerminalText(one: string, other: string): boolean {
  return wrappedAnywhere(one) === wrappedAnywhere(other)
}
