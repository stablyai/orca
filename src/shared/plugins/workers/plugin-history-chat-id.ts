import { splitOrcaJournalSessionPath } from '../../ai-vault/session-display/orca-journal-session-path'
import { LOCAL_EXECUTION_HOST_ID } from '../../execution-host/execution-host'

// Provider transcripts can inherit another account's owner by session ID alone.
export function pluginHistoryChatId(row: {
  executionHostId: string
  filePath: string
  structuredSession?: { sessionId: string }
}): string | undefined {
  const chatId = row.structuredSession?.sessionId
  return row.executionHostId === LOCAL_EXECUTION_HOST_ID &&
    chatId &&
    splitOrcaJournalSessionPath(row.filePath)?.orcaSessionId === chatId
    ? chatId
    : undefined
}
