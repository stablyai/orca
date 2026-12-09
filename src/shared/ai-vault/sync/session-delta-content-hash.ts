import { sha256 } from '../../hashing/sha256'
import { AiVaultSessionRowSchema } from '../contracts/ai-vault-list-rows'
import type { AiVaultListResult } from '../contracts/ai-vault-types'

const encoder = new TextEncoder()

export function sha256Hex(text: string): string {
  return Array.from(sha256(encoder.encode(text)), (byte) =>
    byte.toString(16).padStart(2, '0')
  ).join('')
}

/** Hash the same field order and defaults the desktop reader sees, one row at a time. */
export function sessionDeltaContentHash(
  result: AiVaultListResult,
  digest: (text: string) => string = sha256Hex
): string | null {
  const index = result.sessionIndex
  if (!index || !result.fingerprint) {
    return null
  }
  const hashes = [
    JSON.stringify([
      result.fingerprint,
      index.project.hostId,
      index.project.projectId,
      index.hostIndex,
      index.projectIndex,
      index.fingerprint,
      result.scannedAt,
      result.hiddenRowCount ?? 0
    ]),
    '\n'
  ]
  for (const session of result.sessions) {
    const parsed = AiVaultSessionRowSchema.safeParse(session)
    if (!parsed.success) {
      return null
    }
    hashes.push(digest(JSON.stringify(parsed.data)))
  }
  return digest(hashes.join(''))
}
