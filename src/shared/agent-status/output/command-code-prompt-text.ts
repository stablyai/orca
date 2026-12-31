import { isWhitespaceCode } from '../../text/whitespace-code'
import { foldWhitespace } from '../../text/whitespace-folding'

const ORPHAN_SGR_RE = /\[(?:\d{1,3}(?:;\d{1,3})*)?m/g

export function cleanCommandCodePromptCandidate(value: string): string {
  return foldWhitespace(value)
}

export function isCommandCodeIdlePromptCandidate(value: string): boolean {
  return equalsCommandCodePromptIgnoringWhitespace(
    value.replace(ORPHAN_SGR_RE, ''),
    'Askyourquestion...'
  )
}

function equalsCommandCodePromptIgnoringWhitespace(value: string, expected: string): boolean {
  let expectedIndex = 0
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    if (isWhitespaceCode(code)) {
      continue
    }
    if (value.charAt(index) !== expected.charAt(expectedIndex)) {
      return false
    }
    expectedIndex += 1
  }
  return expectedIndex === expected.length
}
