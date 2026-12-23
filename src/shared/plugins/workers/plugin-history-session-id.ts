import { sha256 } from '@noble/hashes/sha256'
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils'
import { isOrcaJournalSessionPath } from '../../ai-vault/session-display/orca-journal-session-path'
import { isRuntimePathAbsolute } from '../../file-access/cross-platform-path'

// Pi adopts an absolute transcript path. Its basename can repeat across accounts.
export function pluginHistorySessionId(
  row: { agent: string; sessionId: string },
  filePath: string
): string {
  const { agent, sessionId } = row
  if (agent !== 'pi' || !isRuntimePathAbsolute(sessionId) || !isOrcaJournalSessionPath(filePath)) {
    return sessionId
  }
  return bytesToHex(sha256(utf8ToBytes(JSON.stringify([agent, sessionId]))))
}
