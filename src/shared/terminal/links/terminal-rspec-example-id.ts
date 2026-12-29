import type { ParsedTerminalFileLink } from './terminal-links'

// RSpec names examples by nesting id (`a_spec.rb[1:2]`, `[1:1,1:4]`); the path scanner keeps `[1`.
const RSPEC_ID_SWALLOWED_REGEX = /\.\w+\[\d+$/
const RSPEC_EXAMPLE_ID_REGEX = /\[\d+(?:[:,]\d+)*\]/y

export function withoutRspecExampleId(
  link: ParsedTerminalFileLink,
  lineText: string
): ParsedTerminalFileLink {
  if (!RSPEC_ID_SWALLOWED_REGEX.test(link.pathText)) {
    return link
  }
  const pathText = link.pathText.slice(0, link.pathText.lastIndexOf('['))
  const endIndex = link.startIndex + pathText.length
  RSPEC_EXAMPLE_ID_REGEX.lastIndex = endIndex
  if (!lineText.startsWith(pathText, link.startIndex) || !RSPEC_EXAMPLE_ID_REGEX.test(lineText)) {
    return link
  }
  return { ...link, pathText, line: null, column: null, endIndex, displayText: pathText }
}
