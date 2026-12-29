const ORCA_JOURNAL_SESSION_MARKER = '#orca-journal:'

export function buildOrcaJournalSessionPath(dbPath: string, orcaSessionId: string): string {
  return `${dbPath}${ORCA_JOURNAL_SESSION_MARKER}${orcaSessionId}`
}

export function splitOrcaJournalSessionPath(
  filePath: string
): { dbPath: string; orcaSessionId: string } | null {
  const index = filePath.lastIndexOf(ORCA_JOURNAL_SESSION_MARKER)
  if (index <= 0) {
    return null
  }
  const dbPath = filePath.slice(0, index)
  const orcaSessionId = filePath.slice(index + ORCA_JOURNAL_SESSION_MARKER.length)
  if (
    !orcaSessionId ||
    orcaSessionId.includes('/') ||
    orcaSessionId.includes('\\') ||
    orcaSessionId.includes('#')
  ) {
    return null
  }
  return { dbPath, orcaSessionId }
}

export function isOrcaJournalSessionPath(filePath: string): boolean {
  return splitOrcaJournalSessionPath(filePath) !== null
}
