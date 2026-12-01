import { parseOrigin } from '../saelix-connect/discovery-url'
import type { MiotsuConnectionKey } from './miotsu-connection-types'

/** Normalizes the API origin so an uppercase host or default port cannot split one connection. */
export function miotsuConnectionKey(
  installationId: string,
  apiOrigin: string
): MiotsuConnectionKey {
  const normalized = parseOrigin(apiOrigin)
  if (normalized === null) {
    throw new TypeError(`Invalid Miotsu API origin: ${apiOrigin}`)
  }
  return { installationId, apiOrigin: normalized }
}

/** One cache key for `(installation.id, api origin)`; neither member alone identifies state. */
export function miotsuConnectionKeyId(key: MiotsuConnectionKey): string {
  return `${key.installationId}\u0000${key.apiOrigin}`
}

export function sameMiotsuConnectionKey(
  left: MiotsuConnectionKey,
  right: MiotsuConnectionKey
): boolean {
  return left.installationId === right.installationId && left.apiOrigin === right.apiOrigin
}

export type MiotsuIdentityConflict = {
  installationId: string
  existingApiOrigin: string
  candidateApiOrigin: string
}

/** A copied installation id at another origin is a conflict, not the same connection. REQ-012. */
export function findMiotsuIdentityConflict(
  known: readonly MiotsuConnectionKey[],
  candidate: MiotsuConnectionKey
): MiotsuIdentityConflict | null {
  for (const entry of known) {
    if (
      entry.installationId === candidate.installationId &&
      entry.apiOrigin !== candidate.apiOrigin
    ) {
      return {
        installationId: candidate.installationId,
        existingApiOrigin: entry.apiOrigin,
        candidateApiOrigin: candidate.apiOrigin
      }
    }
  }
  return null
}
