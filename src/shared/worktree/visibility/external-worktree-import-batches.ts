import type { Repo } from '../../repository/repo-types'

export type ImportRow = Pick<
  Repo,
  'importedExternalWorktreePaths' | 'forgottenWorktreePaths' | 'externalWorktreeInboxBaselinePaths'
>

type InboxImport = {
  owner: string | undefined
  pending: Set<string>
  releasingForget: Set<string>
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
    if (!entry.pending.size) {
      paths.delete(key)
      continue
    }
    entry.wasAcknowledged = true
    if (entry.owner === id) {
      entry.owner = undefined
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
  const paths = inboxImports.get(repo) ?? new Map<string, InboxImport>()
  const entry = paths.get(key) ?? {
    pending: new Set<string>(),
    releasingForget: new Set<string>(),
    wasAcknowledged: before.wasAcknowledged,
    owner: undefined
  }
  entry.pending.add(id)
  if (!before.wasImported) {
    entry.owner = id
    // A newly observed forget supersedes any release by an older batch.
    if (before.wasForgotten) {
      entry.releasingForget.clear()
    }
    if (before.wasForgotten || entry.releasingForget.size) {
      entry.releasingForget.add(id)
    }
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
    restoreForgotten: entry.releasingForget.delete(id) && !entry.releasingForget.size,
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
