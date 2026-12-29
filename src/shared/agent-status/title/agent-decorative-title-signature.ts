import { detectAgentStatusFromTitle } from './agent-title-status'
import { MAX_OSC_TITLE_CHARS as DECORATIVE_AGENT_TITLE_SIGNATURE_SOURCE_SCAN_LIMIT } from './osc-title-extraction'
import { isWhitespaceCode } from '../../text/whitespace-code'

export function getDecorativeAgentTitleSignature(title: string): string | null {
  // Bound synchronous normalization on renderer hot paths; oversized titles remain ordinary changes.
  if (title.length > DECORATIVE_AGENT_TITLE_SIGNATURE_SOURCE_SCAN_LIMIT) {
    return null
  }
  const status = detectAgentStatusFromTitle(title)
  if (!status) {
    return null
  }
  // Spinner OSC frames can arrive many times a second without changing semantic title/sort state.
  return `${status}:${normalizeDecorativeAgentTitleText(title)}`
}

/** Equal keys mean the title changed only by spinner decoration. */
export function getDecorativeTitleGateKey(rawTitle: string, normalizedTitle: string): string {
  // Stable Pi/Gemini/Grok display normalization also defines their semantic gate.
  const normalizedSignature =
    rawTitle === normalizedTitle ? null : getDecorativeAgentTitleSignature(normalizedTitle)
  const signature = normalizedSignature ?? getDecorativeAgentTitleSignature(rawTitle)
  return signature === null ? `literal\u0000${normalizedTitle}` : `agent\u0000${signature}`
}

export function isDecorativeAgentTitleFrameChange(prevTitle: string, nextTitle: string): boolean {
  const prevSignature = getDecorativeAgentTitleSignature(prevTitle)
  return prevSignature !== null && prevSignature === getDecorativeAgentTitleSignature(nextTitle)
}

function normalizeDecorativeAgentTitleText(title: string): string {
  let normalized = ''
  let pendingWhitespace = false
  let leadingFrame = -1
  for (let index = 0; index < title.length; index += 1) {
    const code = title.charCodeAt(index)
    if (normalized.length === 0 && (isWhitespaceCode(code) || isSpinnerFrameGlyph(code))) {
      if (leadingFrame === -1 && isSpinnerFrameGlyph(code)) {
        leadingFrame = code
      }
      continue
    }
    // Why: Codex repeats its leading frame as a word inside the title (`⠙ renaming... ⠙ |
    // scratch`), so that copy folds like whitespace too; other braille stays title text.
    if (isWhitespaceCode(code) || (code === leadingFrame && isStandaloneGlyph(title, index))) {
      pendingWhitespace = normalized.length > 0
      continue
    }
    if (pendingWhitespace) {
      normalized += ' '
      pendingWhitespace = false
    }
    normalized += title.charAt(index)
  }
  return normalized
}

function isStandaloneGlyph(title: string, index: number): boolean {
  const next = index + 1 < title.length ? title.charCodeAt(index + 1) : null
  return isWhitespaceCode(title.charCodeAt(index - 1)) && (next === null || isWhitespaceCode(next))
}

// Why: braille (most agents) plus quarter circles (Claude Code 2.1.228+, #13889).
function isSpinnerFrameGlyph(code: number): boolean {
  return (code >= 0x2800 && code <= 0x28ff) || (code >= 0x25d0 && code <= 0x25d3)
}
