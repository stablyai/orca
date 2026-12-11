import { createHash } from 'node:crypto'
import { readFileSync, realpathSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { ORCAD_LAUNCHER_FILENAME, ORCAD_SERVER_ENTRY_FILENAME } from './orcad-artifacts'
import {
  ORCAD_STANDALONE_POSIX_EXECUTABLE,
  ORCAD_STANDALONE_WINDOWS_EXECUTABLE
} from './orcad-standalone-executable'

export const ORCAD_BUILD_HASH_LENGTH = 16
export const ORCAD_BUILD_HASH_FILENAME = '.build-hash'

const BUILD_HASH_RE = /^[0-9a-f]{16}$/

/** The launcher embeds its server digest, keeping the hash older clients calculate. */
export function hashOrcadLauncher(entryPath: string): string {
  const dir = dirname(entryPath)
  const candidates =
    basename(entryPath) === ORCAD_LAUNCHER_FILENAME
      ? [
          join(dir, ORCAD_STANDALONE_POSIX_EXECUTABLE),
          join(dir, ORCAD_STANDALONE_WINDOWS_EXECUTABLE),
          entryPath
        ]
      : [entryPath]
  let entry: string | undefined
  let lastError: unknown
  for (const candidate of candidates) {
    try {
      entry = realpathSync(candidate)
      break
    } catch (error) {
      lastError = error
    }
  }
  if (entry === undefined) {
    throw lastError
  }
  const entryName = basename(entry)
  const isStandalone =
    entryName === ORCAD_STANDALONE_POSIX_EXECUTABLE ||
    entryName === ORCAD_STANDALONE_WINDOWS_EXECUTABLE
  const launcher =
    entryName === ORCAD_SERVER_ENTRY_FILENAME
      ? join(dirname(entry), ORCAD_LAUNCHER_FILENAME)
      : entry
  const hashFile = join(dirname(entry), ORCAD_BUILD_HASH_FILENAME)
  const filesToRead = isStandalone ? [hashFile, launcher] : [launcher]
  for (const file of filesToRead) {
    try {
      const content = readFileSync(file)
      if (file === hashFile) {
        const precomputed = content.toString('utf8').trim().toLowerCase()
        if (BUILD_HASH_RE.test(precomputed)) {
          return precomputed
        }
        continue
      }
      return createHash('sha256').update(content).digest('hex').slice(0, ORCAD_BUILD_HASH_LENGTH)
    } catch (error) {
      if (file === launcher) {
        throw error
      }
    }
  }
  throw lastError
}
