import { sessionDeltaContentHash, sha256Hex } from './session-delta-content-hash'
import { readAiVaultListResult } from '../contracts/ai-vault-list-result'
import type { AiVaultListArgs, AiVaultListResult } from '../contracts/ai-vault-types'
import { aiVaultLocalScanKey } from '../scanning/ai-vault-local-scan-key'

/** Each slot names a row in the base, or -1 for the next transmitted row. */
export type AiVaultSessionDelta = {
  base: string
  order: number[]
  orderHash: string
  contentHash?: string
}

function materialize(
  value: unknown,
  base?: AiVaultListResult,
  recoverLegacyRows = false
): AiVaultListResult | null {
  const result = readAiVaultListResult(value, recoverLegacyRows)
  if (!result) {
    return null
  }
  const { sessionDelta, ...body } = result
  if (result.unchanged) {
    const next = result.sessionIndex
    const prior = base?.sessionIndex
    if (
      !base?.fingerprint ||
      base.fingerprint !== result.fingerprint ||
      prior?.project.hostId !== next?.project.hostId ||
      prior?.project.projectId !== next?.project.projectId ||
      prior?.hostIndex !== next?.hostIndex ||
      prior?.projectIndex !== next?.projectIndex ||
      prior?.fingerprint !== next?.fingerprint
    ) {
      return null
    }
    return { ...base, scannedAt: result.scannedAt }
  }
  if (!sessionDelta) {
    return result
  }
  if (
    !base?.sessionIndex ||
    base.fingerprint !== sessionDelta.base ||
    !result.sessionIndex ||
    !result.fingerprint ||
    typeof sessionDelta.contentHash !== 'string' ||
    result.issues.length !== 0 ||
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
  const snapshot = { ...body, sessions }
  return changed === result.sessions.length &&
    sha256Hex(JSON.stringify([...ids])) === sessionDelta.orderHash &&
    sessionDeltaContentHash(snapshot) === sessionDelta.contentHash
    ? snapshot
    : null
}

/** Each host leg retains its exact wire projection, including when the caller merges several hosts. */
export function indexedAiVaultHostReader() {
  const snapshots = new Map<string, AiVaultListResult>()
  return async (
    host: string,
    args: AiVaultListArgs,
    read: (options: AiVaultListArgs) => Promise<unknown>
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
    const result = materialize(reply, previous) ?? materialize(await fetchFull(), undefined, true)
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
