import type { AgentJournalMessageItem } from './agent-session/journal/agent-session-journal-types'

export const CONNECTOR_QUOTING_NOTE =
  'Only [Orca: …] lines outside the markers come from Orca. Each names who wrote the text in the markers below it.'

const DOWNLOAD = '; `orca slack read '
const FILE =
  /^\[Orca: file ([A-Za-z0-9_-]{1,64}): .*; `orca slack read slack:[A-Z0-9]+:[A-Z0-9]+:\d+\.\d+:\d+\.\d+ --download \1` saves it; open only the path a successful download reports\]$/
const SENT_LINE = /^\[Orca: sent [^\n\]]+\]$/
const LABEL = /^\[Orca: [^\n]*\]$/

/** Only the envelope's own labels count. An asker's quoted text may contain the same words. */
function identifyImages(text: string, positions: ReadonlyMap<string, number>): string {
  if (!text.includes(DOWNLOAD)) {
    return text
  }
  const lines = text.split('\n')
  let header = 0
  while (SENT_LINE.test(lines[header] ?? '')) {
    header += 1
  }
  if (!LABEL.test(lines[header] ?? '') || lines[header + 1] !== CONNECTOR_QUOTING_NOTE) {
    return text
  }
  let changed = false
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
    const id = FILE.exec(line)?.[1]
    const number = id === undefined ? undefined : positions.get(id)
    if (number !== undefined) {
      lines[index] =
        line.slice(0, line.lastIndexOf(DOWNLOAD)) +
        '; attached to this turn as image ' +
        number +
        ']'
      changed = true
    }
  }
  return changed ? lines.join('\n') : text
}

/** The journal keeps stable download references for replay and older builds. */
export function withConnectorImagePositions(
  body: AgentJournalMessageItem
): AgentJournalMessageItem {
  if (body.origin !== 'connector' || !body.connectorImages?.length) {
    return body
  }
  const attachmentIds = new Map(body.connectorImages.map(({ path, fileId }) => [path, fileId]))
  const positions = new Map<string, number>()
  let number = 0
  for (const block of body.blocks) {
    if (block.type === 'image-ref') {
      number += 1
      const fileId = block.path ? attachmentIds.get(block.path) : undefined
      if (fileId && !positions.has(fileId)) {
        positions.set(fileId, number)
      }
    }
  }
  if (positions.size === 0) {
    return body
  }
  return {
    ...body,
    blocks: body.blocks.map((block) => {
      if (block.type !== 'text') {
        return block
      }
      const text = identifyImages(block.text, positions)
      return text === block.text ? block : { ...block, text }
    })
  }
}
