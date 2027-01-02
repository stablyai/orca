// Shared placeholder line for files in earlier thread/topic messages across connectors.
import { sliceAtGraphemeCodeUnitLimit } from '../text/surrogate-safe-text-slice'

const MAX_NAME_LENGTH = 64
const SAFE_MESSAGE_REF = /^[A-Za-z0-9:._/%-]+$/
const FILE_ID = /^[A-Za-z0-9_-]{1,64}$/
const FILE_TYPE = /^[a-z0-9.+-]{1,64}\/[a-z0-9.+-]{1,64}$/i
const MAX_HISTORY_FILES_PER_MESSAGE = 10

export const isConnectorFileId = (id: string | undefined): id is string =>
  Boolean(id && FILE_ID.test(id))

type ConnectorHistoryFile = {
  id?: string
  name?: string
  type?: string
  kind?: string
  /** Why it can't be downloaded, shown in place of the command. */
  unavailable?: string
}

// A name keeps letters, digits and a few separators, so it can't end the line or bracket a role.
export function shownConnectorName(name: string | undefined): string | null {
  const cleaned = (name ?? '')
    .normalize('NFKC')
    .replace(/[^\p{L}\p{M}\p{N} .'_-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return sliceAtGraphemeCodeUnitLimit(cleaned, MAX_NAME_LENGTH).trim() || null
}

/** Formats one earlier-message file line for any connector CLI command. */
export function formatConnectorFileLine(
  file: ConnectorHistoryFile,
  ref: string | null,
  command = 'slack',
  options?: { prefix?: string; fallback?: string }
): string {
  const kind = file.kind || 'file'
  const name = shownConnectorName(file.name)
  const type = file.type && FILE_TYPE.test(file.type) ? `, ${file.type}` : ''
  const prefix = options?.prefix ?? ''
  const { unavailable } = file
  if (
    unavailable ||
    ref === null ||
    !SAFE_MESSAGE_REF.test(ref) ||
    !file.id ||
    !FILE_ID.test(file.id)
  ) {
    return (
      options?.fallback ??
      `[${kind}${name ? `: ${name}${type}` : type ? `: ${type.slice(2)}` : ''}${unavailable ? `; ${unavailable}` : ''}]`
    )
  }
  const label = name ?? (prefix ? 'a file' : undefined)
  return `[${prefix}${kind} ${file.id}${label ? `: ${label}${type}` : type}; \`orca ${command} read ${ref} --download ${file.id}\` saves it]`
}

/** Formats up to MAX_HISTORY_FILES_PER_MESSAGE placeholder lines, noting overflow. */
export function formatConnectorFileLines(
  files: readonly ConnectorHistoryFile[],
  ref: string | null,
  command = 'slack'
): string {
  const lines = files
    .slice(0, MAX_HISTORY_FILES_PER_MESSAGE)
    .map((f) => formatConnectorFileLine(f, ref, command))
  return (
    files.length > MAX_HISTORY_FILES_PER_MESSAGE
      ? [...lines, '[more files on this message than are listed here]']
      : lines
  ).join('\n')
}
