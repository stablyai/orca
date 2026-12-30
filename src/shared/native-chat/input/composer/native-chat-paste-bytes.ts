// Share exact PTY composer bytes across desktop/mobile.

import {
  sanitizeBracketedPasteText,
  UNFRAMED_AGENT_INPUT_MAX_BYTES,
  wrapTerminalBracketedPasteText
} from '../../../terminal/input/terminal-bracketed-paste-text'
import { getTerminalInputByteLength } from '../../../terminal/input/terminal-input'

// PTY Enter is carriage return, not newline.
const SUBMIT = '\r'

/** Any CR/LF, including a trailing newline, needs bracketed-paste framing. */
export function isMultilineDraft(text: string): boolean {
  return /[\r\n]/.test(text)
}

/** Write Enter separately from the framed body; see buildNativeChatPasteBytes. */
export const NATIVE_CHAT_SUBMIT = SUBMIT

/** Build sanitized body bytes, bracket-framed for tabbed, multiline or long input, without submit.
 * Claude Code reads an unframed tab as a Tab key press and drops it.
 * Agent TUIs treat CR in the same PTY write as pasted body, leaving text unsent. Write NATIVE_CHAT_SUBMIT separately after a short delay,
 * matching orca-runtime writeTerminalAction Enter handling. */
export function buildNativeChatPasteBytes(
  text: string,
  options?: { forceFrame?: boolean }
): string {
  // Sanitize unframed text too so pasted scrollback cannot inject terminal escapes.
  const sanitized = sanitizeBracketedPasteText(text)
  if (
    options?.forceFrame ||
    isMultilineDraft(text) ||
    text.includes('\t') ||
    getTerminalInputByteLength(sanitized) > UNFRAMED_AGENT_INPUT_MAX_BYTES
  ) {
    return wrapTerminalBracketedPasteText(text)
  }
  return sanitized
}

/** Codex can absorb a following Enter into an unframed text burst. Empty text (image-only send) stays empty. */
export function buildNativeChatPasteBytesForAgent(
  text: string,
  agent: string | null | undefined
): string {
  return buildNativeChatPasteBytes(text, { forceFrame: agent === 'codex' && text !== '' })
}

/** Image attachments must look like a real terminal image paste to Claude/Codex
 *  TUIs. A plain typed path (or @file mention) is treated as text/file-read. */
export function buildNativeChatImagePasteBytes(filePath: string): string {
  return wrapTerminalBracketedPasteText(filePath)
}
