import { sessionIdFromFileStem } from '../../ai-vault/scanning/session-file-id'
import { isOrcaJournalSessionPath } from '../../ai-vault/session-display/orca-journal-session-path'
import {
  getRuntimePathBasename,
  isRuntimePathAbsolute
} from '../../file-access/cross-platform-path'

// A Pi journal keeps the full adopted path for native ownership. Only the plugin sees the file ID.
export function pluginHistorySessionId(
  row: { agent: string; sessionId: string },
  filePath: string
): string {
  const { agent, sessionId } = row
  if (agent !== 'pi' || !isRuntimePathAbsolute(sessionId) || !isOrcaJournalSessionPath(filePath)) {
    return sessionId
  }
  const name = getRuntimePathBasename(sessionId, 'windows')
  const dot = name.lastIndexOf('.')
  return sessionIdFromFileStem(dot > 0 ? name.slice(0, dot) : name)
}
