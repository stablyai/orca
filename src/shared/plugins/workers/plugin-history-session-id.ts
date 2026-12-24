import { sha256 } from '@noble/hashes/sha256'
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils'

// Reserve the entire output format so a literal Pi header cannot impersonate a projected key.
export function pluginHistorySessionId(row: { agent: string; sessionId: string }): string {
  const { agent, sessionId } = row
  if (agent !== 'pi' || (!/[\\/]/.test(sessionId) && !/^[a-f0-9]{64}-pi$/.test(sessionId))) {
    return sessionId
  }
  const digest = sha256(utf8ToBytes(JSON.stringify([agent, sessionId])))
  return `${bytesToHex(digest)}-pi`
}
