import type { ConnectorEarlierOwn } from './connectors/connector-cloud-contract'
import { fenceQuotedText } from './quoted-text-fence'
import {
  isConnectorFileId,
  isConnectorFileType,
  isSlackMessageRef
} from './connector-asker-file-validation'
import { connectorImagePosition } from './connector-attachment-positions'

// A part of the request Orca doesn't carry: the bot asks for it rather than guessing.
const notShown = (what: string) =>
  `[Orca: part of their request isn't shown here (${what}); ask them for it before acting on that part]`

type EarlierOwnFile = NonNullable<ConnectorEarlierOwn['messages'][number]['files']>[number]

function earlierOwnFile(
  file: EarlierOwnFile,
  shownName: (value: string) => string | null,
  ref: string | null,
  positions: ReadonlyMap<string, number> | undefined
): string {
  if (ref === null || !isConnectorFileId(file.id)) {
    return notShown('a file in it')
  }
  const name = shownName(file.name) ?? 'a file'
  const type = isConnectorFileType(file.type) ? `, ${file.type}` : ''
  const position = positions?.get(file.id)
  if (position !== undefined) {
    return `[Orca: file ${file.id}: ${name}${type}${connectorImagePosition(position)}`
  }
  return `[Orca: file ${file.id}: ${name}${type}; \`orca slack read ${ref} --download ${file.id}\` saves it; open only the path a successful download reports]`
}

// A bare mention's request: the asker's own messages before it, each fenced under its own Orca line.
export function connectorEarlierOwnParts(
  earlier: ConnectorEarlierOwn,
  shownName: (value: string) => string | null,
  positions: ReadonlyMap<string, number> | undefined
): string[] {
  return [
    ...(earlier.more ? [notShown('they wrote more before these')] : []),
    ...earlier.messages.flatMap((message) => {
      const ref =
        message.messageRef !== undefined && isSlackMessageRef(message.messageRef)
          ? message.messageRef
          : null
      return [
        `[Orca: their own earlier message in this thread, ${new Date(message.at).toISOString()}, part of their request]`,
        fenceQuotedText(message.text),
        ...(message.files ?? []).map((file) => earlierOwnFile(file, shownName, ref, positions)),
        ...(message.filesMore ? [notShown('more files in it')] : []),
        ...(message.shared ? [notShown('a message they shared in it')] : []),
        ...(message.cut ? [notShown('the rest of this message')] : [])
      ]
    })
  ]
}
