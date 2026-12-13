import { extractTerminalFileLinkReadings } from './terminal-links'

// Every reading a host that checks files is offered.
export function allReadings(lineText: string) {
  const { links, guesses } = extractTerminalFileLinkReadings(lineText)
  return [...links, ...guesses]
}

export function readingsAt(lineText: string, column: number) {
  return allReadings(lineText)
    .filter((link) => column >= link.startIndex && column < link.endIndex)
    .map(({ pathText, line, column }) => ({ pathText, line, column }))
}
