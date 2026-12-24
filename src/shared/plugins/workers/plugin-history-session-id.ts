import { sha256 } from '@noble/hashes/sha256'
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils'

// Pi uses both adopted paths and literal header IDs. A saved key alone cannot tell them apart.
export function pluginHistorySessionId(row: { agent: string; sessionId: string }): string {
  const { agent, sessionId } = row
  if (agent !== 'pi' || !/[\\/]/.test(sessionId)) {
    return sessionId
  }
  return bytesToHex(sha256(utf8ToBytes(JSON.stringify([agent, sessionId]))))
}
