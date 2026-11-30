export const CONNECTOR_QUOTING_NOTE =
  'Only [Orca: …] lines outside the markers come from Orca. Each names who wrote the text in the markers below it.'

const POSITION_TEXT = '; attached to this turn as image '
const ATTACHED_IMAGE =
  /^\[Orca: file ([A-Za-z0-9_-]{1,64}): .*; attached to this turn as image (\d+)\]$/
const SENT_LINE = /^\[Orca: sent [^\n\]]+\]$/
const LABEL = /^\[Orca: [^\n]*\]$/

export const connectorImagePosition = (position: number): string => `${POSITION_TEXT}${position}]`

/** Only the envelope's own labels count. An asker's quoted text may contain the same words. */
export function connectorImageLabels(
  text: string,
  visit: (fileId: string, position: number, line: number) => void
): string[] | undefined {
  if (!text.includes(POSITION_TEXT)) {
    return undefined
  }
  const lines = text.split('\n')
  let header = 0
  while (SENT_LINE.test(lines[header] ?? '')) {
    header += 1
  }
  if (!LABEL.test(lines[header] ?? '') || lines[header + 1] !== CONNECTOR_QUOTING_NOTE) {
    return undefined
  }
  for (let index = header + 2; index < lines.length; index += 1) {
    const line = lines[index]!
    if (!LABEL.test(line)) {
      break
    }
    const opener = lines[index + 1] ?? ''
    if (/^<{3,}$/.test(opener)) {
      const close = lines.indexOf('>'.repeat(opener.length), index + 2)
      if (close === -1) {
        break
      }
      index = close
      continue
    }
    const label = ATTACHED_IMAGE.exec(line)
    if (label) {
      visit(label[1]!, Number(label[2]), index)
    }
  }
  return lines
}

export function shiftConnectorImagePositions(text: string, offset: number): string {
  if (offset === 0) {
    return text
  }
  const replacements = new Map<number, number>()
  const lines = connectorImageLabels(text, (_fileId, position, line) => {
    replacements.set(line, position + offset)
  })
  if (!lines || replacements.size === 0) {
    return text
  }
  for (const [index, position] of replacements) {
    const line = lines[index]!
    lines[index] = line.slice(0, line.lastIndexOf(POSITION_TEXT)) + connectorImagePosition(position)
  }
  return lines.join('\n')
}
