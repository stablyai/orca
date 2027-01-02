// Strip redundant leading status glyphs/prefixes only from known agent titles; the tab already shows the provider icon.
const LEADING_AGENT_TITLE_DECORATION_RE =
  /^(?:[\u2733\u2726\u23F2\u25C7\u270B\u25B2\u2800-\u28FF\u25D0-\u25D3]+|[.*]\s)\s*/

// Strip redundant spinner glyphs placed right after a segment separator (e.g. ZCode's "ZC | ⠋ Thinking").
const SEGMENT_LEADING_SPINNER_RE = /(\|\s*)[\u2800-\u28FF\u25D0-\u25D3]+\s*/g

export function stripLeadingAgentTitleDecorationOrEmpty(title: string): string {
  return title.replace(LEADING_AGENT_TITLE_DECORATION_RE, '').trimStart()
}

/** Whether a wrapped header is a neutral host/shell label rather than an agent frame. */
export function isNeutralAgentTitleWrapper(header: string): boolean {
  // ASCII activity tokens include trailing whitespace, so classify before right trimming.
  const lexical = header.trimStart()
  if (stripLeadingAgentTitleDecorationOrEmpty(lexical) !== lexical) {
    return false
  }
  const trimmed = lexical.trim()
  return (
    !trimmed.includes(':') ||
    /^(?:[^\s@:[\]]+@(?:\[[^\]]+\]|[^\s:]+)|\[[^\]\s]+@[^\]\s]+\]):\s*(?:[~/]|[A-Za-z]:[\\/])/.test(
      trimmed
    ) ||
    /^[A-Za-z]:[\\/]/.test(trimmed)
  )
}

export function stripLeadingAgentTitleDecoration(title: string): string {
  const stripped = stripLeadingAgentTitleDecorationOrEmpty(title).replace(
    SEGMENT_LEADING_SPINNER_RE,
    '$1'
  )
  // Retain glyph-only titles rather than producing blank tab labels.
  return stripped.length > 0 ? stripped : title
}
