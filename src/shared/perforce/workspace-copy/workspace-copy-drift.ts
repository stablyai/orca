import { lstat } from 'node:fs/promises'
import { join } from 'node:path'
import type { P4Record } from '../p4-tagged-output'
import type { WorkspaceCopyHost } from './workspace-copy-host'
import type { WorkspaceCopyNames } from './workspace-copy-names'
import { haveRevisions, unescapeP4Path, type ClientPathMap } from './workspace-copy-p4'
import type { CopySource } from './workspace-copy-source'

const STAT_CONCURRENCY = 64

type Stamp = { size: number; mtimeMs: number }

async function stampOf(path: string): Promise<Stamp | null> {
  const info = await lstat(path).catch(() => null)
  // Why whole milliseconds: some copiers keep timestamps only to the millisecond.
  return info?.isFile() ? { size: info.size, mtimeMs: Math.trunc(info.mtimeMs) } : null
}

/**
 * Tracked files whose copy differs from the source in size or modification time, by have-list key.
 * A sync there and back while the tree copy ran leaves the have-list as it was, but the copy with
 * the other revision's bytes and an older time than the source's. Copies keep timestamps, so a
 * file nothing touched matches; one missing from the copy (a skipped folder) is the restore's job.
 */
async function trackedFilesDifferingFromSource(
  sourceRoot: string,
  copyRoot: string,
  tracked: ClientPathMap,
  skip: ReadonlySet<string>
): Promise<Set<string>> {
  const differing = new Set<string>()
  const entries = [...tracked].filter(([key]) => !skip.has(key))
  let next = 0
  const worker = async (): Promise<void> => {
    while (next < entries.length) {
      const [key, { rel }] = entries[next++]
      const parts = rel.split('/')
      const [copied, original] = await Promise.all([
        stampOf(join(copyRoot, ...parts)),
        stampOf(join(sourceRoot, ...parts))
      ])
      if (
        copied &&
        original &&
        (copied.size !== original.size || copied.mtimeMs !== original.mtimeMs)
      ) {
        differing.add(key)
      }
    }
  }
  await Promise.all(Array.from({ length: STAT_CONCURRENCY }, worker))
  return differing
}

/**
 * The source's have-list as the tree copy ended, and the tracked files whose copy differs from the
 * source then. Files the source has open (or edited unopened) differ on purpose; the restore steps
 * put those back.
 */
export async function compareCopyWithSource(
  host: WorkspaceCopyHost,
  source: CopySource,
  names: WorkspaceCopyNames,
  sourceOpened: readonly P4Record[]
): Promise<{ have: ClientPathMap; differing: Set<string> }> {
  const have = await haveRevisions(host, source.client, source.root)
  const prefix = `//${source.client}/`.toLowerCase()
  const opened = new Set(
    sourceOpened
      .map((record) => record.clientFile ?? '')
      .filter((clientFile) => clientFile.toLowerCase().startsWith(prefix))
      .map((clientFile) => unescapeP4Path(clientFile.slice(prefix.length)).toLowerCase())
  )
  return {
    have,
    differing: await trackedFilesDifferingFromSource(source.root, names.copyRoot, have, opened)
  }
}
