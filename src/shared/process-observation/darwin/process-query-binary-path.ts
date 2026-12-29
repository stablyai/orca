import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { access, readFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { ProcessQueryError } from './process-query-protocol'

export const PROCESS_QUERY_BINARY_NAME = 'orca-process-query'

export type ProcessQueryPathEnv = {
  platform?: NodeJS.Platform
  arch?: string
  execPath?: string
  argv1?: string
  resourcesPath?: string
  env?: NodeJS.ProcessEnv
  moduleDir?: string
}

function addUnique(list: string[], candidate: string | null | undefined): void {
  if (!candidate || !isAbsolute(candidate) || list.includes(candidate)) {
    return
  }
  list.push(candidate)
}

function repoRootFromModuleDir(moduleDir: string): string | null {
  let current = resolve(moduleDir)
  for (let depth = 0; depth < 10; depth += 1) {
    if (
      current.endsWith('/out/main') ||
      current.endsWith('/out/cli') ||
      current.endsWith('/out/orcad') ||
      current.endsWith('/src/shared/process-observation/darwin')
    ) {
      if (current.endsWith('/src/shared/process-observation/darwin')) {
        return resolve(current, '../../../..')
      }
      return resolve(current, '../..')
    }
    const parent = dirname(current)
    if (parent === current) {
      break
    }
    current = parent
  }
  return null
}

/**
 * Ordered absolute candidate paths for `orca-process-query`.
 * Never probes `process.cwd()` so untrusted workspaces cannot plant a helper binary.
 */
export function processQueryBinaryCandidates(options: ProcessQueryPathEnv = {}): string[] {
  const platform = options.platform ?? process.platform
  if (platform !== 'darwin') {
    return []
  }
  const arch = options.arch ?? process.arch
  const execPath = options.execPath ?? process.execPath
  const argv1 = options.argv1 ?? process.argv[1]
  const env = options.env ?? process.env
  const resourcesPath =
    options.resourcesPath ??
    ('resourcesPath' in process && typeof process.resourcesPath === 'string'
      ? process.resourcesPath
      : undefined) ??
    env.ORCA_APP_RESOURCES_PATH
  const moduleDir = options.moduleDir ?? __dirname

  const candidates: string[] = []

  // Explicit override for dev/test harnesses (absolute paths only).
  const override = env.ORCA_DARWIN_PROCESS_QUERY_BIN?.trim()
  if (override && isAbsolute(override)) {
    addUnique(candidates, override)
  }

  // Packaged Orca.app, staged Orca Agents.app, and dev Electron.app (Contents/MacOS/).
  const execDir = dirname(execPath)
  if (execDir.endsWith('/Contents/MacOS')) {
    addUnique(candidates, join(execDir, PROCESS_QUERY_BINARY_NAME))
  }

  // Fork-fallback Orca Helper.app and desktop Bun AOT orca-runtime.
  if (resourcesPath && isAbsolute(resourcesPath)) {
    addUnique(candidates, resolve(resourcesPath, '..', 'MacOS', PROCESS_QUERY_BINARY_NAME))
  }

  // Standalone Bun orcad and pinned Node orcad slots (bin/orca-process-query).
  // Never probe process.argv[1] in Electron (can be a user-opened document path in ~/Documents)
  // or Bun virtual /$bunfs/ paths.
  addUnique(candidates, join(execDir, 'bin', PROCESS_QUERY_BINARY_NAME))
  const isElectron = typeof process.versions.electron === 'string'
  if (!isElectron && argv1 && isAbsolute(argv1) && !argv1.startsWith('/$bunfs/')) {
    addUnique(candidates, join(dirname(argv1), 'bin', PROCESS_QUERY_BINARY_NAME))
  }

  // Unpackaged checkout build (native/process-query-macos/.build/darwin-<arch>/).
  const repoRoot = repoRootFromModuleDir(moduleDir)
  if (repoRoot) {
    addUnique(
      candidates,
      join(
        repoRoot,
        'native',
        'process-query-macos',
        '.build',
        `darwin-${arch}`,
        PROCESS_QUERY_BINARY_NAME
      )
    )
  }

  return candidates
}

/** Server packages record the helper's checksum beside it; signed apps have none. */
async function matchesRecordedChecksum(path: string): Promise<boolean> {
  const recorded = await readFile(`${path}.sha256`, 'utf8').catch((error: unknown) => {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return null
    }
    throw error
  })
  return (
    recorded === null ||
    createHash('sha256')
      .update(await readFile(path))
      .digest('hex') === recorded.trim()
  )
}

/** First executable candidate, or null. Throws `unavailable` for an altered one, which must never run. */
export async function resolveProcessQueryBinaryPath(
  options: ProcessQueryPathEnv = {}
): Promise<string | null> {
  const candidates = processQueryBinaryCandidates(options)
  for (const candidate of candidates) {
    try {
      await access(candidate, constants.X_OK)
    } catch {
      continue
    }
    if (!(await matchesRecordedChecksum(candidate).catch(() => false))) {
      throw new ProcessQueryError('unavailable', 'orca-process-query does not match its checksum')
    }
    return candidate
  }
  return null
}
