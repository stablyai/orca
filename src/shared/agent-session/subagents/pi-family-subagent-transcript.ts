const SUBAGENT_SESSION_ID_DELIMITER = '::subagent::'
const SUBAGENT_TRANSCRIPT_PATH_MAX_LENGTH = 1024

export type PiFamilySubagentTranscriptAgent = 'omp' | 'pi'

export function isPiFamilySubagentTranscriptAgent(
  agent: string | null | undefined
): agent is PiFamilySubagentTranscriptAgent {
  return agent === 'omp' || agent === 'pi'
}

export function encodeSubagentTranscriptSessionId(
  parentSessionId: string,
  subagentId: string
): string {
  return `${parentSessionId}${SUBAGENT_SESSION_ID_DELIMITER}${subagentId}`
}

export function parseSubagentTranscriptSessionId(
  sessionId: string
): { parentSessionId: string; subagentId: string } | null {
  const index = sessionId.indexOf(SUBAGENT_SESSION_ID_DELIMITER)
  if (index <= 0) {
    return null
  }
  const parentSessionId = sessionId.slice(0, index).trim()
  const subagentId = sessionId.slice(index + SUBAGENT_SESSION_ID_DELIMITER.length).trim()
  if (!parentSessionId || !subagentId) {
    return null
  }
  return { parentSessionId, subagentId }
}

export function isWindowsTranscriptPath(path: string): boolean {
  return path.startsWith('\\\\') || /^[A-Za-z]:[\\/]/.test(path)
}

function isAbsoluteTranscriptPath(path: string): boolean {
  return path.startsWith('/') || isWindowsTranscriptPath(path)
}

function hasUnsafePathSegments(path: string): boolean {
  const segments = isWindowsTranscriptPath(path) ? path.split(/[\\/]+/) : path.split(/\/+/)
  return segments.some((segment) => segment === '.' || segment === '..')
}

/** Accept only bounded absolute `.jsonl` paths without traversal segments. */
export function normalizeSubagentTranscriptPath(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined
  }
  const trimmed = value.trim()
  if (
    trimmed.length === 0 ||
    trimmed.length > SUBAGENT_TRANSCRIPT_PATH_MAX_LENGTH ||
    trimmed.includes('\0') ||
    !trimmed.toLowerCase().endsWith('.jsonl') ||
    !isAbsoluteTranscriptPath(trimmed) ||
    hasUnsafePathSegments(trimmed)
  ) {
    return undefined
  }
  return trimmed
}

export function isSafeSubagentFileStem(subagentId: string): boolean {
  return (
    subagentId.length > 0 &&
    subagentId !== '.' &&
    subagentId !== '..' &&
    !subagentId.includes('/') &&
    !subagentId.includes('\\') &&
    !subagentId.includes('\0') &&
    !subagentId.includes('..')
  )
}

/** Preserve the execution host's separator when a desktop client derives a remote OMP path. */
export function deriveOmpSubagentTranscriptPath(
  parentTranscriptPath: string | null | undefined,
  subagentId: string
): string | undefined {
  const normalizedParent = normalizeSubagentTranscriptPath(parentTranscriptPath)
  const trimmedId = subagentId.trim()
  if (!normalizedParent || !isSafeSubagentFileStem(trimmedId)) {
    return undefined
  }
  const windowsPath = isWindowsTranscriptPath(normalizedParent)
  const separator = windowsPath ? '\\' : '/'
  const slashIndex = windowsPath
    ? Math.max(normalizedParent.lastIndexOf('/'), normalizedParent.lastIndexOf('\\'))
    : normalizedParent.lastIndexOf('/')
  if (slashIndex < 0) {
    return undefined
  }
  const dir = normalizedParent.slice(0, slashIndex)
  const fileName = normalizedParent.slice(slashIndex + 1)
  const stem = fileName.slice(0, -'.jsonl'.length)
  if (!stem) {
    return undefined
  }
  const prefix = dir.length === 0 ? separator : dir
  return `${prefix}${separator}${stem}${separator}${trimmedId}.jsonl`
}
