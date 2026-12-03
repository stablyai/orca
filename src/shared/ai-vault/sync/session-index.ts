import { sha256 } from '../../hashing/sha256'
import { AiVaultSessionIndexCheckpointSchema } from '../contracts/ai-vault-session-index-checkpoint'
import type { AiVaultListArgs, AiVaultListResult } from '../contracts/ai-vault-types'
import { aiVaultLocalScanKey } from '../scanning/ai-vault-local-scan-key'

/** Each slot names a row in the base, or -1 for the next transmitted row. */
export type AiVaultSessionDelta = { base: string; order: number[]; orderHash: string }

function materialize(
  result: AiVaultListResult | null,
  base?: AiVaultListResult
): AiVaultListResult | null {
  if (!result || !Array.isArray(result.sessions) || !Array.isArray(result.issues)) {
    return null
  }
  if (
    (result.sessionIndex !== undefined &&
      !AiVaultSessionIndexCheckpointSchema.safeParse(result.sessionIndex).success) ||
    (base?.sessionIndex !== undefined &&
      !AiVaultSessionIndexCheckpointSchema.safeParse(base.sessionIndex).success)
  ) {
    return null
  }
  const { sessionDelta, ...body } = result
  if (result.unchanged) {
    return base?.fingerprint && base.fingerprint === result.fingerprint
      ? {
          ...base,
          scannedAt: result.scannedAt,
          sessionIndex: result.sessionIndex ?? base.sessionIndex
        }
      : null
  }
  if (!sessionDelta) {
    return result
  }
  if (
    !base?.sessionIndex ||
    base.fingerprint !== sessionDelta.base ||
    !result.sessionIndex ||
    !result.fingerprint ||
    !Array.isArray(sessionDelta.order) ||
    base.sessionIndex.project.hostId !== result.sessionIndex.project.hostId ||
    base.sessionIndex.project.projectId !== result.sessionIndex.project.projectId ||
    base.sessionIndex.hostIndex > result.sessionIndex.hostIndex ||
    base.sessionIndex.projectIndex > result.sessionIndex.projectIndex
  ) {
    return null
  }
  let changed = 0
  const ids = new Set<string>()
  const sessions: AiVaultListResult['sessions'] = []
  for (const slot of sessionDelta.order) {
    const row = slot === -1 ? result.sessions[changed++] : base.sessions[slot]
    if (!Number.isSafeInteger(slot) || !row || ids.has(row.id)) {
      return null
    }
    ids.add(row.id)
    sessions.push(row)
  }
  const hash = sha256(new TextEncoder().encode(JSON.stringify(sessions.map((row) => row.id))))
  const orderHash = Array.from(hash, (byte) => byte.toString(16).padStart(2, '0')).join('')
  return changed === result.sessions.length && orderHash === sessionDelta.orderHash
    ? { ...body, sessions }
    : null
}

/** Each host leg retains its exact wire projection, including when the caller merges several hosts. */
export function indexedAiVaultHostReader() {
  const snapshots = new Map<string, AiVaultListResult>()
  return async (
    host: string,
    args: AiVaultListArgs,
    read: (options: AiVaultListArgs) => Promise<AiVaultListResult | null>
  ): Promise<AiVaultListResult> => {
    const key = JSON.stringify([host, aiVaultLocalScanKey(args)])
    const base = snapshots.get(key)
    const previous = args.force ? undefined : base
    const fetchFull = () =>
      read({ ...args, force: true, sessionIndex: undefined, afterFingerprint: null })
    const reply = await read({
      ...args,
      sessionIndex: previous?.sessionIndex,
      afterFingerprint: previous?.fingerprint ?? null
    })
    const result = materialize(reply, previous) ?? materialize(await fetchFull())
    if (!result) {
      throw new Error('Session History full snapshot could not be verified')
    }
    if (result.issues.some((issue) => issue.kind === 'host')) {
      return base && !result.sessions.length ? { ...result, sessions: base.sessions } : result
    }
    if (result.fingerprint && snapshots.get(key) === base) {
      snapshots.delete(key)
      snapshots.set(key, result)
      if (snapshots.size > 8) {
        snapshots.delete(snapshots.keys().next().value!)
      }
    }
    return result
  }
}
