import type { Repo } from '../../repository/repo-types'

export type ImportRow = Pick<
  Repo,
  'importedExternalWorktreePaths' | 'forgottenWorktreePaths' | 'externalWorktreeInboxBaselinePaths'
>

// Old sidebars send a path delta on failure but no batch ID or success message.
export const LEGACY_IMPORT = Symbol('legacy sidebar import')
export type InboxImportId = string | typeof LEGACY_IMPORT

type InboxImport = {
  owners: Set<InboxImportId>
  pending: Set<InboxImportId>
  releasingForget: Set<InboxImportId>
  wasAcknowledged: boolean
}

// A removal ends the current import, but earlier batches can still own discovery effects.
const inboxImports = new WeakMap<ImportRow, Map<string, InboxImport>>()

export function confirmInboxImport(repo: ImportRow, id: string): void {
  const paths = inboxImports.get(repo)
  if (!paths) {
    return
  }
  for (const [key, entry] of paths) {
    if (!entry.pending.delete(id)) {
      continue
    }
    entry.wasAcknowledged = true
    if (entry.owners.has(id)) {
      entry.owners.clear()
    }
    if (entry.releasingForget.has(id)) {
      entry.releasingForget.clear()
    }
    if (!entry.owners.size && !entry.releasingForget.size) {
      paths.delete(key)
    }
  }
}

export function startInboxImport(
  repo: ImportRow,
  id: InboxImportId,
  key: string,
  before: { wasImported: boolean; wasForgotten: boolean; wasAcknowledged: boolean }
): void {
  const existing = inboxImports.get(repo)
  if (before.wasImported && before.wasAcknowledged && !existing?.has(key)) {
    return
  }
  if (!before.wasImported && id === LEGACY_IMPORT) {
    // Only another legacy import reuses this ID. A distinct batch can still overlap its rollback.
    releaseInboxPath(repo, LEGACY_IMPORT, key)
  }
  const paths = existing ?? new Map<string, InboxImport>()
  const entry: InboxImport = paths.get(key) ?? {
    pending: new Set(),
    releasingForget: new Set(),
    wasAcknowledged: before.wasAcknowledged,
    owners: new Set()
  }
  if (!before.wasImported) {
    entry.owners.clear()
    // A newly observed forget supersedes any release by an older batch.
    if (before.wasForgotten) {
      entry.releasingForget.clear()
    }
  }
  entry.pending.add(id)
  if (!before.wasImported || entry.owners.size) {
    entry.owners.add(id)
  }
  if ((!before.wasImported && before.wasForgotten) || entry.releasingForget.size) {
    entry.releasingForget.add(id)
  }
  paths.set(key, entry)
  inboxImports.set(repo, paths)
}

/** Release the claim and report which changes a failed refresh may undo. */
export function releaseInboxPath(repo: ImportRow, id: InboxImportId, key: string) {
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
  } else {
    paths?.delete(key)
  }
}
