import type { Repo } from '../../repository/repo-types'

export type ImportRow = Pick<
  Repo,
  'importedExternalWorktreePaths' | 'forgottenWorktreePaths' | 'externalWorktreeInboxBaselinePaths'
>

type InboxImport = {
  owner: string | undefined
  pending: Set<string>
  wasForgotten: boolean
  wasAcknowledged: boolean
}

// Overlapping imports share discovery effects, but only one owns the import itself.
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
    if (!entry.owner || entry.owner === id) {
      paths.delete(key)
    } else {
      // A successful predecessor made the visibility and discovery changes permanent.
      entry.wasForgotten = false
      entry.wasAcknowledged = true
    }
  }
}

export function startInboxImport(
  repo: ImportRow,
  id: string,
  key: string,
  before: Pick<InboxImport, 'wasForgotten' | 'wasAcknowledged'>
): void {
  const paths = inboxImports.get(repo) ?? new Map<string, InboxImport>()
  const entry = paths.get(key) ?? { ...before, pending: new Set<string>(), owner: id }
  entry.pending.add(id)
  entry.owner = id
  paths.set(key, entry)
  inboxImports.set(repo, paths)
}

export function rollbackInboxPath(repo: ImportRow, id: string, key: string) {
  const paths = inboxImports.get(repo)
  const entry = paths?.get(key)
  if (!entry?.pending.delete(id)) {
    return
  }
  const remove = entry.owner === id
  if (remove) {
    entry.owner = undefined
  }
  const last = entry.pending.size === 0
  if (last) {
    paths?.delete(key)
  }
  return {
    remove,
    restoreForgotten: last && entry.wasForgotten,
    restoreUnacknowledged: last && !entry.wasAcknowledged
  }
}

export function supersedeInboxImport(repo: ImportRow, key: string, reversible: boolean): void {
  const paths = inboxImports.get(repo)
  const entry = paths?.get(key)
  if (entry && reversible) {
    // A worker claims visibility, leaving the sidebar's discovery changes reversible.
    entry.owner = undefined
  } else {
    paths?.delete(key)
  }
}
