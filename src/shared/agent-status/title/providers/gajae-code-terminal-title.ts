import { isNeutralAgentTitleWrapper } from '../agent-title-decoration'
import { titleHasAnyLegacyAgentName } from '../agent-name-token-match'

// GJC titles itself `GJC` or `GJC: <session>` (title-generator, tmux `GJC: #{session_name}`);
// a bare name behind a braille spinner is the same frame. A `gjc` token inside task text is not identity.
const GAJAE_CODE_HEADER_RE = /^gjc(?::|$)/i
const GAJAE_CODE_BARE_TITLE_RE = /^(?:gjc|gajae code)$/i
const GAJAE_CODE_SPINNER_TITLE_RE = /^[\u2800-\u28ff]+\s*(?:gjc|gajae code)$/i

function unwrapNeutralTitle(title: string): string {
  let candidate = title.trim()
  let boundary = candidate.indexOf(' | ')
  while (boundary >= 0) {
    const header = candidate.slice(0, boundary + 3)
    if (!isNeutralAgentTitleWrapper(header) || titleHasAnyLegacyAgentName(header)) {
      break
    }
    const rest = candidate.slice(boundary + 3).trim()
    if (!rest) {
      break
    }
    candidate = rest
    boundary = candidate.indexOf(' | ')
  }
  return candidate
}

/** True only for a header GJC emits, or its whole name as the title. */
export function isGajaeCodeTerminalTitle(title: string): boolean {
  const trimmed = unwrapNeutralTitle(title)
  if (!trimmed) {
    return false
  }
  if (GAJAE_CODE_HEADER_RE.test(trimmed) || GAJAE_CODE_BARE_TITLE_RE.test(trimmed)) {
    return true
  }
  return GAJAE_CODE_SPINNER_TITLE_RE.test(trimmed)
}
