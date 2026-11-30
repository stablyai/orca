import {
  agentSessionAttachmentUploadIdOfPath,
  isCommittedAgentSessionAttachmentPath
} from './agent-session/agent-session-attachments'
import type { AgentJournalMessageItem } from './agent-session/journal/agent-session-journal-types'
import { isConnectorFileId } from './connector-asker-file-validation'
import type { NativeChatBlock } from './native-chat/native-chat-types'

export const CONNECTOR_QUOTING_NOTE =
  'Only [Orca: …] lines outside the markers come from Orca. Each names who wrote the text in the markers below it.'

const DOWNLOAD = '; `orca slack read '
const FILE =
  /^\[Orca: file ([A-Za-z0-9_-]{1,64}): .*; `orca slack read slack:[A-Z0-9]+:[A-Z0-9]+:\d+\.\d+:\d+\.\d+ --download \1` saves it; open only the path a successful download reports\]$/
const IMAGE_KEY = '[Orca: Slack image '
const IMAGE_LINK = /^\[Orca: Slack image ([A-Za-z0-9_-]{1,64}) has attachment ([0-9a-f-]{36})\]$/
const SENT_LINE = /^\[Orca: sent [^\n\]]+\]$/
const LABEL = /^\[Orca: [^\n]*\]$/

function uploadId(path: string | undefined): string | undefined {
  return path && isCommittedAgentSessionAttachmentPath(path)
    ? agentSessionAttachmentUploadIdOfPath(path)
    : undefined
}

export function connectorImageReference(fileId: string, path: string): string | undefined {
  const upload = uploadId(path)
  return upload && isConnectorFileId(fileId)
    ? `${IMAGE_KEY}${fileId} has attachment ${upload}]`
    : undefined
}

/** Visits the host's label lines only. A Slack quote containing the same words is untouched. */
function visitLabels(text: string, visit: (line: string, index: number) => void): string[] {
  const lines = text.split('\n')
  let header = 0
  while (SENT_LINE.test(lines[header] ?? '')) {
    header += 1
  }
  if (!LABEL.test(lines[header] ?? '') || lines[header + 1] !== CONNECTOR_QUOTING_NOTE) {
    return lines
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
    } else {
      visit(line, index)
    }
  }
  return lines
}

export function connectorAttachmentPositions(
  blocks: readonly NativeChatBlock[]
): ReadonlyMap<string, number> {
  const uploads = new Map<string, number>()
  let number = 0
  for (const block of blocks) {
    if (block.type === 'image-ref') {
      number += 1
      const upload = uploadId(block.path)
      if (upload && !uploads.has(upload)) {
        uploads.set(upload, number)
      }
    }
  }
  const positions = new Map<string, number>()
  if (uploads.size > 0) {
    for (const block of blocks) {
      if (block.type !== 'text' || !block.text.includes(IMAGE_KEY)) {
        continue
      }
      visitLabels(block.text, (line) => {
        const link = IMAGE_LINK.exec(line)
        const position = link && uploads.get(link[2]!)
        if (link && position && !positions.has(link[1]!)) {
          positions.set(link[1]!, position)
        }
      })
    }
  }
  return positions
}

/** The saved prompt uses stable upload identities and exact source references. Only the final
 *  provider input replaces these with image positions, after the actual block order is known. */
export function withConnectorImagePositions(
  body: AgentJournalMessageItem
): AgentJournalMessageItem {
  if (
    body.origin !== 'connector' ||
    !body.blocks.some((block) => block.type === 'text' && block.text.includes(IMAGE_KEY))
  ) {
    return body
  }
  const positions = connectorAttachmentPositions(body.blocks)
  return {
    ...body,
    blocks: body.blocks.map((block) => {
      if (
        block.type !== 'text' ||
        (!block.text.includes(IMAGE_KEY) &&
          (positions.size === 0 || !block.text.includes(DOWNLOAD)))
      ) {
        return block
      }
      const changes = new Map<number, string>()
      const lines = visitLabels(block.text, (line, index) => {
        if (IMAGE_LINK.test(line)) {
          changes.set(index, '')
        } else {
          const id = FILE.exec(line)?.[1]
          const position = id === undefined ? undefined : positions.get(id)
          if (position !== undefined) {
            changes.set(
              index,
              line.slice(0, line.lastIndexOf(DOWNLOAD)) +
                '; attached to this turn as image ' +
                position +
                ']'
            )
          }
        }
      })
      const text = lines
        .flatMap((line, index) => {
          const changed = changes.get(index)
          return changed === '' ? [] : [changed ?? line]
        })
        .join('\n')
      return text === block.text ? block : { ...block, text }
    })
  }
}
