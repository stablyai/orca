import type { Repo } from '../../repository/repo-types'

export type ImportRow = Pick<
  Repo,
  'importedExternalWorktreePaths' | 'forgottenWorktreePaths' | 'externalWorktreeInboxBaselinePaths'
>

type InboxImport = {
  owners: Set<string>
  pending: Set<string>
  releasingForget: Set<string>
  wasAcknowledged: boolean
}

// A removal ends the current import, but earlier batches can still own discovery effects.
const inboxImports = new WeakMap<ImportRow, Map<string, InboxImport>>()
// Older clients identify a rollback by path alone. A new import starts a new claim.
const workerClaims = new WeakMap<ImportRow, Set<string>>()

export function confirmInboxImport(repo: ImportRow, id: string): void {
  const paths = inboxImports.get(repo)
  if (!paths) {
    return
  }
  for (const [key, entry] of paths) {
    if (!entry.pending.delete(id)) {
      continue
    }
    if (!entry.pending.size) {
      paths.delete(key)
      continue
    }
    entry.wasAcknowledged = true
    if (entry.owners.has(id)) {
      entry.owners.clear()
    }
    if (entry.releasingForget.has(id)) {
      entry.releasingForget.clear()
    }
  }
}

export function startInboxImport(
  repo: ImportRow,
  id: string,
  key: string,
  before: { wasImported: boolean; wasForgotten: boolean; wasAcknowledged: boolean }
): void {
  const existing = inboxImports.get(repo)
  if (before.wasImported && before.wasAcknowledged && !existing?.has(key)) {
    return
  }
  const paths = existing ?? new Map<string, InboxImport>()
  const entry = paths.get(key) ?? {
    pending: new Set<string>(),
    releasingForget: new Set<string>(),
    wasAcknowledged: before.wasAcknowledged,
    owners: new Set<string>()
  }
  entry.pending.add(id)
  if (!before.wasImported) {
    workerClaims.get(repo)?.delete(key)
    entry.owners.clear()
    // A newly observed forget supersedes any release by an older batch.
    if (before.wasForgotten) {
      entry.releasingForget.clear()
    }
  }
  if (!before.wasImported || entry.owners.size) {
    entry.owners.add(id)
  }
  if ((!before.wasImported && before.wasForgotten) || entry.releasingForget.size) {
    entry.releasingForget.add(id)
  }
  paths.set(key, entry)
  inboxImports.set(repo, paths)
}

export function rollbackInboxPath(repo: ImportRow, id: string, key: string) {
  const paths = inboxImports.get(repo)
  const entry = paths?.get(key)
  if (!entry?.pending.delete(id)) {
    return
  }
  const remove = entry.owners.delete(id) && !entry.owners.size
  const last = entry.pending.size === 0
  if (last) {
    paths?.delete(key)
  }
  return {
    remove,
    restoreForgotten: entry.releasingForget.delete(id) && !entry.releasingForget.size,
    restoreUnacknowledged: last && !entry.wasAcknowledged
  }
}

export function supersedeInboxImport(repo: ImportRow, key: string, reversible: boolean): void {
  const paths = inboxImports.get(repo)
  if (reversible) {
    // A worker claims visibility, leaving the sidebar's discovery changes reversible.
    paths?.get(key)?.owners.clear()
    const claims = workerClaims.get(repo) ?? new Set<string>()
    claims.add(key)
    workerClaims.set(repo, claims)
  } else {
    workerClaims.get(repo)?.delete(key)
    paths?.delete(key)
  }
}

export function workerClaimedImport(repo: ImportRow, key: string): boolean {
  return workerClaims.get(repo)?.has(key) ?? false
}

export function releaseWorkerClaim(repo: ImportRow, key: string): void {
  workerClaims.get(repo)?.delete(key)
}
