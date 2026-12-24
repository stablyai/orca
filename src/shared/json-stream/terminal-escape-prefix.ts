import {
  classifyTerminalEscapeIntroducer,
  findTerminalEscapeSequenceEnd
} from '../terminal/protocol/escape/terminal-escape-introducer'

const ESC = 0x1b
const OPEN_BRACE = 0x7b
// Why: a Command's tab colors and titles are a few hundred chars; a longer escape run is left for the parser to reject.
const MAX_ESCAPE_PREFIX_CHARS = 64 * 1024

/** End after the final byte of a CSI or short escape, read as CSI_SEQUENCE_PATTERN and ESCAPE_SEQUENCE_PATTERN do, or -1. */
function sequenceEnd(line: string, index: number, csi: boolean): number {
  let unit = line.charCodeAt(index)
  while (csi && unit >= 0x30 && unit <= 0x3f) {
    index += 1
    unit = line.charCodeAt(index)
  }
  while (unit >= 0x20 && unit <= 0x2f) {
    index += 1
    unit = line.charCodeAt(index)
  }
  return unit >= (csi ? 0x40 : 0x30) && unit <= 0x7e ? index + 1 : -1
}

/** End of the complete escape sequences that open the text, or -1 when none or one is unfinished. */
function escapePrefixEnd(text: string): number {
  if (text.charCodeAt(0) !== ESC) {
    return -1
  }
  const prefix = text.slice(0, MAX_ESCAPE_PREFIX_CHARS)
  let end = 0
  while (prefix.charCodeAt(end) === ESC) {
    const introducer = classifyTerminalEscapeIntroducer(prefix.charCodeAt(end + 1))
    if (introducer === 'osc' || introducer === 'string') {
      const last = findTerminalEscapeSequenceEnd(prefix, end, introducer)
      end = last === -1 ? -1 : last + 1
    } else {
      const csi = introducer === 'csi'
      end = sequenceEnd(prefix, csi ? end + 2 : end + 1, csi)
    }
    if (end === -1) {
      return -1
    }
  }
  return end
}

/** A Command that sets the tab color or title before starting its agent glues those escapes to the agent's first JSON line. */
export function withoutTerminalEscapePrefix(line: string): string {
  const end = escapePrefixEnd(line)
  // Why: only complete leading escapes are cut, so a brace in a title or a record's own controls stay put.
  return end !== -1 && line.charCodeAt(end) === OPEN_BRACE ? line.slice(end) : line
}

/** The same cut for a plain-text model listing, whose first line holds a model id instead of `{`. */
export function withoutLeadingTerminalEscapes(text: string): string {
  const end = escapePrefixEnd(text)
  return end === -1 ? text : text.slice(end)
}
