import { lstat } from 'node:fs/promises'
import { join } from 'node:path'
import type { P4Record } from '../p4-tagged-output'
import type { WorkspaceCopyHost } from './workspace-copy-host'
import type { WorkspaceCopyNames } from './workspace-copy-names'
import {
  clientPathKey,
  haveRevisions,
  unescapeP4Path,
  type ClientPathMap
} from './workspace-copy-p4'
import { isPathUnder, samePath, type CopySource } from './workspace-copy-source'

const STAT_CONCURRENCY = 64
// Why a tolerance: some copiers set times through a float and land a fraction of a millisecond off,
// while a sync rewrites the file and moves its time by seconds.
const SAME_TIME_MS = 1

type Stamp = { size: number; mtimeMs: number }

/** What the tree copy left out on purpose (absolute paths); those files are restored separately. */
export type CopyExclusions = { folders: readonly string[]; files: readonly string[] }

function isExcluded(path: string, exclusions: CopyExclusions): boolean {
  return (
    exclusions.folders.some((folder) => isPathUnder(path, folder)) ||
    exclusions.files.some((file) => samePath(path, file))
  )
}

async function stampOf(path: string): Promise<Stamp | null> {
  const info = await lstat(path).catch(() => null)
  return info?.isFile() ? { size: info.size, mtimeMs: info.mtimeMs } : null
}

/**
 * Tracked files whose copy differs from the source in size or modification time, or is missing from
 * the copy, by have-list key. A sync there and back while the tree copy ran leaves the have-list as
 * it was, but the copy with the other revision's bytes (or none, when the sync deleted the file) and
 * an older time than the source's. Copies keep timestamps, so a file nothing touched matches; one
 * in an excluded folder is missing on purpose and the restore puts it back.
 */
async function trackedFilesDifferingFromSource(
  sourceRoot: string,
  copyRoot: string,
  tracked: ClientPathMap,
  skip: ReadonlySet<string>,
  exclusions: CopyExclusions
): Promise<Set<string>> {
  const differing = new Set<string>()
  const entries = [...tracked].filter(([key]) => !skip.has(key))
  let next = 0
  const worker = async (): Promise<void> => {
    while (next < entries.length) {
      const [key, { rel }] = entries[next++]
      const parts = rel.split('/')
      const sourcePath = join(sourceRoot, ...parts)
      const [copied, original] = await Promise.all([
        stampOf(join(copyRoot, ...parts)),
        stampOf(sourcePath)
      ])
      if (!original) {
        continue
      }
      const missing = !copied && !isExcluded(sourcePath, exclusions)
      if (
        missing ||
        (copied &&
          (copied.size !== original.size ||
            Math.abs(copied.mtimeMs - original.mtimeMs) >= SAME_TIME_MS))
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
  sourceOpened: readonly P4Record[],
  exclusions: CopyExclusions
): Promise<{ have: ClientPathMap; differing: Set<string> }> {
  const have = await haveRevisions(host, source.client, source.root)
  const prefix = `//${source.client}/`.toLowerCase()
  const opened = new Set(
    sourceOpened
      .map((record) => record.clientFile ?? '')
      .filter((clientFile) => clientFile.toLowerCase().startsWith(prefix))
      .map((clientFile) => clientPathKey(unescapeP4Path(clientFile.slice(prefix.length))))
  )
  return {
    have,
    differing: await trackedFilesDifferingFromSource(
      source.root,
      names.copyRoot,
      have,
      opened,
      exclusions
    )
  }
}
