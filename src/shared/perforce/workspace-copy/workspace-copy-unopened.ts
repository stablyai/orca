import { escapeP4FileArg } from '../p4-command'
import { parseTaggedOutput, type P4Record } from '../p4-tagged-output'
import { relativeTo } from './workspace-copy-files'
import type { WorkspaceCopyHost } from './workspace-copy-host'
import { clientPathKey, findStream, openedRecords } from './workspace-copy-p4'
import { isPathUnder, type CopySource } from './workspace-copy-source'

/**
 * Tracked files the source edited or deleted without opening them, as `opened`-shaped records so the
 * restore steps put them back like open files; `skipped` says why the source was not checked. -m
 * keeps it to a quick mtime check in an ordinary workspace; sparse streams are skipped because their
 * reconcile resolves every file against the parent (>15 min on a Unity copy).
 */
export async function sourceUnopenedChanges(
  host: WorkspaceCopyHost,
  source: CopySource
): Promise<{ records: P4Record[]; skipped: string | null }> {
  const type = source.stream ? (await findStream(host, source.stream, source.root))?.Type : ''
  if (type === 'sparsedev' || type === 'sparserel') {
    return { records: [], skipped: `${source.stream} is a sparse stream` }
  }
  const result = await host.p4(
    ['-ztag', '-c', source.client, 'reconcile', '-n', '-e', '-d', '-m', `//${source.client}/...`],
    { cwd: source.root }
  )
  if (result.code !== 0 && !/no file\(s\) to reconcile/i.test(result.stderr)) {
    return { records: [], skipped: result.stderr.trim() || `p4 reconcile exited ${result.code}` }
  }
  const records: P4Record[] = []
  for (const record of parseTaggedOutput(result.stdout)) {
    // Tagged reconcile names the local file in clientFile; the restore steps want //client/ syntax.
    const local = record.clientFile ?? ''
    if (!isPathUnder(local, source.root) || !['edit', 'delete'].includes(record.action ?? '')) {
      continue
    }
    const rel = escapeP4FileArg(relativeTo(source.root, local))
    records.push({ ...record, clientFile: `//${source.client}/${rel}` })
  }
  return { records, skipped: null }
}

/**
 * Everything the copy must put back to the depot: files open before or after the tree copy (some
 * may have been opened while it ran) and unopened edits, one record per file, latest first.
 */
export async function sourceChangesToUndo(
  host: WorkspaceCopyHost,
  source: CopySource,
  openedBefore: readonly P4Record[],
  warnings: string[]
): Promise<P4Record[]> {
  const openedAfter = await openedRecords(host, source.client, source.root)
  const unopened = await sourceUnopenedChanges(host, source)
  if (unopened.skipped) {
    warnings.push(
      `Edits made in ${source.client} without opening the files were not checked (${unopened.skipped}); the copy may hold them.`
    )
  } else {
    // Why: reconcile -m skips a file whose time matches its have revision, to keep the scan quick.
    warnings.push(
      `Edits made in ${source.client} without opening the files were found by modification time; one that kept the file's original time was not checked, so the copy may hold it.`
    )
  }
  const byFile = new Map<string, P4Record>()
  for (const record of [...openedAfter, ...openedBefore, ...unopened.records]) {
    const key = clientPathKey(record.clientFile ?? '')
    if (!byFile.has(key)) {
      byFile.set(key, record)
    }
  }
  return [...byFile.values()]
}
