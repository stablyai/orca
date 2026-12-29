import {
  classifyTerminalEscapeIntroducer,
  findTerminalEscapeSequenceEnd
} from './terminal-escape-introducer'

const ESC = '\x1b'
// Longest unfinished escape carried into the next read; anything longer is noise, not a split.
const MAX_CARRIED_ESCAPE_CHARS = 512

/* oxlint-disable no-control-regex -- these match terminal escape sequences, which start with ESC */
const NON_CSI_RE = /\x1b(?!\[)/
const CSI_RE = /^\x1b\[([?>=<]?)([0-9:;]*)([ -/]*[@-~])/
const UNFINISHED_CSI_RE = /^\x1b\[[?>=<]?[0-9:;]*[ -/]*$/
// Terminal control strings (titles, graphics, queries) never paint their payload text.
const STRING_RE =
  /^\x1b(?:\][^\x07\x18\x1a\x1b\x9c]*(?:[\x07\x18\x1a\x9c]|\x1b\\|(?=\x1b(?!\\|$)))|[PX^_][^\x18\x1a\x1b\x9c]*(?:[\x18\x1a\x9c]|\x1b\\|(?=\x1b(?!\\|$))))/
const STRING_START_RE = /^\x1b[\]PX^_]/

type TerminalEscapeObserver = {
  onCsi: (privateMarker: string, params: string, final: string) => void
  onText: (text: string) => void
}

/** Incremental painted-text/CSI reader; terminal string payloads are never painted text. */
export function createTerminalEscapeScanner(observer: TerminalEscapeObserver): {
  canSkipTextAndCsi: (data: string) => boolean
  observe: (data: string) => void
} {
  let carry = ''
  return {
    // An observer ignoring text and CSI must still track strings and split escapes.
    canSkipTextAndCsi(data: string): boolean {
      return (
        !carry &&
        (!data.includes(ESC) ||
          (!NON_CSI_RE.test(data) && !UNFINISHED_CSI_RE.test(data.slice(data.lastIndexOf(ESC)))))
      )
    },
    observe(data: string): void {
      const input = carry + data
      carry = ''
      let index = 0
      while (index < input.length) {
        let escapeAt = input.indexOf(ESC, index)
        if (escapeAt === -1) {
          observer.onText(input.slice(index))
          break
        }
        observer.onText(input.slice(index, escapeAt))
        const pendingStart = escapeAt + 1
        while (classifyTerminalEscapeIntroducer(input.charCodeAt(escapeAt + 1)) === 'execute') {
          if (input.charCodeAt(escapeAt + 1) === 0x18 || input.charCodeAt(escapeAt + 1) === 0x1a) {
            break
          }
          escapeAt += 1
        }
        let rest = input.slice(escapeAt)
        if (escapeAt >= pendingStart) {
          observer.onText(input.slice(pendingStart, escapeAt + 1).replaceAll(/[^\n]/g, ''))
          const end = input.indexOf(ESC, escapeAt + 2)
          rest = ESC + input.slice(escapeAt + 1, end === -1 ? input.length : end + 2)
        }
        const sequence = CSI_RE.exec(rest) ?? STRING_RE.exec(rest)
        if (sequence) {
          if (sequence[0][1] === '[') {
            observer.onCsi(sequence[1], sequence[2], sequence[3])
          }
          index = escapeAt + sequence[0].length
          continue
        }
        if (STRING_START_RE.test(rest)) {
          carry = rest.slice(0, 2) + (rest.endsWith(ESC) ? ESC : '')
          break
        }
        if (isUnfinishedEscape(rest)) {
          carry = rest
          break
        }
        if (classifyTerminalEscapeIntroducer(rest.charCodeAt(1)) === 'intermediate') {
          const end = findTerminalEscapeSequenceEnd(input, escapeAt, 'intermediate')
          if (end === -1) {
            if (rest.length <= MAX_CARRIED_ESCAPE_CHARS) {
              carry = rest
            }
            break
          }
          index = end + 1
          continue
        }
        index = rest[1] === ESC ? escapeAt + 1 : escapeAt + 2
      }
    }
  }
}

function isUnfinishedEscape(rest: string): boolean {
  if (rest.length > MAX_CARRIED_ESCAPE_CHARS) {
    return false
  }
  return rest === ESC || UNFINISHED_CSI_RE.test(rest)
}
