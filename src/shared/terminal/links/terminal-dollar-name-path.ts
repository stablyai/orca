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

/** The path from `startIndex` read on through the `$` name at `dollarIndex`; null when none is there. */
export function readDollarNameRange(
  lineText: string,
  startIndex: number,
  dollarIndex: number
): DetectedTerminalFileLinkRange | null {
  DOLLAR_NAME_CONTINUATION_REGEX.lastIndex = dollarIndex
  const continuation = DOLLAR_NAME_CONTINUATION_REGEX.exec(lineText)?.[0]
  return continuation
    ? trimTerminalPathBoundaryPunctuation(
        lineText.slice(startIndex, dollarIndex) + continuation,
        startIndex
      )
    : null
}
