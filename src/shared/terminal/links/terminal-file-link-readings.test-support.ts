import { extractTerminalFileLinkReadings } from './terminal-links'

// Every reading a host that checks files is offered.
export function allReadings(lineText: string, windowsHost = false) {
  const { links, guesses } = extractTerminalFileLinkReadings(lineText, windowsHost)
  return [...links, ...guesses]
}

export function readingsAt(lineText: string, column: number, windowsHost = false) {
  return allReadings(lineText, windowsHost)
    .filter((link) => column >= link.startIndex && column < link.endIndex)
    .map(({ pathText, line, column }) => ({ pathText, line, column }))
}
