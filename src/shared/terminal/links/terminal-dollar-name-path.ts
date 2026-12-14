import {
  LOCAL_PATH_CHAR,
  LOCAL_PATH_LOCATION,
  trimTerminalPathBoundaryPunctuation,
  type DetectedTerminalFileLinkRange
} from './terminal-file-link-detection-ranges'

// Why: `$` is shell text more often than a name, so a path through one (`src/routes/$postId.tsx`) is only a guess.
const DOLLAR_NAME_CONTINUATION_REGEX = new RegExp(
  String.raw`\$(?:\$|${LOCAL_PATH_CHAR})*${LOCAL_PATH_LOCATION}`,
  'uy'
)

/** The path from `startIndex` read on through the `$` name at `dollarIndex`, and where its text ends untrimmed. */
export function readDollarNameRange(
  lineText: string,
  startIndex: number,
  dollarIndex: number
): { range: DetectedTerminalFileLinkRange; rawEndIndex: number } | null {
  DOLLAR_NAME_CONTINUATION_REGEX.lastIndex = dollarIndex
  const continuation = DOLLAR_NAME_CONTINUATION_REGEX.exec(lineText)?.[0]
  if (!continuation) {
    return null
  }
  const rawEndIndex = dollarIndex + continuation.length
  const range = trimTerminalPathBoundaryPunctuation(
    lineText.slice(startIndex, rawEndIndex),
    startIndex
  )
  return range && { range, rawEndIndex }
}
