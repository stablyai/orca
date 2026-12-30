import type { RuntimeTerminalRead } from '../../terminal/runtime/runtime-terminal-contracts'

export type UnsentTerminalLoss = 'picture' | 'paste' | 'picture-and-paste' | 'text'

export type UnsentTerminalInput = { words: string; loss: UnsentTerminalLoss | null; draft: string }

const PICTURE_LABEL = /\[Image\s+#\d+\]/g
const PASTE_LABEL =
  /\[Pasted\s+(?:text\s+#\d+(?:\s+\+\d+\s+lines)?\]|Content\s+\d+\s+chars\](?:\s+#\d+)?)/g

export function parseUnsentTerminalInput(draft: string): UnsentTerminalInput {
  const withoutPictures = draft.replace(PICTURE_LABEL, '')
  const words = withoutPictures.replace(PASTE_LABEL, '')
  const [picture, paste, trimmed] = [
    withoutPictures !== draft,
    words !== withoutPictures,
    words.trim()
  ]
  return {
    words: !trimmed
      ? ''
      : (picture || paste) && !/^[ \t]/.test(draft)
        ? trimmed
        : words.replace(/^\n+/, '').trimEnd(),
    loss: picture ? (paste ? 'picture-and-paste' : 'picture') : paste ? 'paste' : null,
    draft
  }
}

export type TerminalInputRead = Pick<
  RuntimeTerminalRead,
  'draft' | 'composer' | 'closing' | 'source'
> & {
  tail?: readonly string[]
}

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

export function isSameTerminalText(one: string, other: string): boolean {
  const unwrap = (t: string) => t.replace(/^\n+/, '').trimEnd().replaceAll('\n', ' ')
  return unwrap(one) === unwrap(other)
}
