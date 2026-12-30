import { resolveNativeChatTranscriptAgent } from '../../native-chat/native-chat-agent-support'
import type { RuntimeTerminalRead } from '../../terminal/runtime/runtime-terminal-contracts'

/** What an agent's input line holds that no other place can take over: closing its terminal deletes it. */
export type UnsentTerminalLoss = 'picture' | 'paste' | 'picture-and-paste' | 'text'

export type UnsentTerminalInput = {
  words: string
  loss: UnsentTerminalLoss | null
  /** Names exactly what would be lost, so a yes for one picture does not cover the next. */
  lossKey: string
}

// Claude and Codex stand labels in for these. A narrow terminal wraps one at its spaces.
const PICTURE_LABEL = /\[Image\s+#\d+\]/g
const PASTE_LABEL = /\[Pasted\s+(?:text\s+#\d+[^\]]*|Content\s+\d+\s+chars)\](?:\s+#\d+)?/g

export function parseUnsentTerminalInput(draft: string): UnsentTerminalInput {
  const pictures = draft.match(PICTURE_LABEL) ?? []
  const pastes = draft.match(PASTE_LABEL) ?? []
  const loss = pictures.length
    ? pastes.length
      ? 'picture-and-paste'
      : 'picture'
    : pastes.length
      ? 'paste'
      : null
  return {
    words: draft.replace(PICTURE_LABEL, '').replace(PASTE_LABEL, '').trim(),
    loss,
    lossKey: [...pictures, ...pastes].join().replace(/\s+/g, ' ')
  }
}

export type TerminalInputRead = Pick<
  RuntimeTerminalRead,
  'draft' | 'draftIncomplete' | 'source'
> & {
  tail?: readonly string[]
}

/** Null when the host could not show the screen: that is not an empty line. */
export function readUnsentTerminalInput(
  read: TerminalInputRead | null | undefined
): UnsentTerminalInput | null {
  if (!read || read.source === 'screen-unavailable') {
    return null
  }
  const input = parseUnsentTerminalInput(read.draft ?? '')
  return read.draftIncomplete
    ? { ...input, loss: 'text', lossKey: `text:${read.draft ?? ''}` }
    : input
}

/** Agents whose input box Orca reads whole, so an unreadable one hides something. */
export function readsAgentInputBox(agent: string): boolean {
  const transcript = resolveNativeChatTranscriptAgent(agent)
  return transcript === 'claude' || transcript === 'codex'
}

const unspaced = (text: string): string => text.replace(/\s+/g, '')

/** What only the terminal's line holds. `held`, once taken from that line, stands at its start or
 *  end when more was typed; an agent puts a message it was stopped on back as the whole line.
 *  Agents break long lines, so spacing is left out. */
export function terminalOnlyWords(
  words: string,
  held: string | null | undefined,
  status?: { prompt?: string; interrupted?: boolean }
): string {
  const typed = unspaced(words)
  if (status?.interrupted && status.prompt && typed === unspaced(status.prompt)) {
    return ''
  }
  const taken = unspaced(held ?? '')
  const atEnd = typed.endsWith(taken)
  if (!taken || !(atEnd || typed.startsWith(taken))) {
    return words
  }
  const gaps = [...words.matchAll(/\S/g)].map(({ index }) => index)
  return atEnd
    ? words.slice(0, gaps[typed.length - taken.length]).trim()
    : words.slice(gaps[taken.length]).trim()
}
