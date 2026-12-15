type GitCommandRunner = (args: string[]) => Promise<{ stdout: string }>

export type GitConfigSnapshot = Map<string, string[]>

export async function readGitConfigSnapshot(runGit: GitCommandRunner): Promise<GitConfigSnapshot> {
  return parseGitConfigListSnapshot((await runGit(['config', '--list', '-z'])).stdout)
}

// Mirror config --get exit 1 for absent keys; empty success changes caller behavior.
export class GitConfigSnapshotKeyNotFoundError extends Error {
  constructor(key: string) {
    super(`git config --get found no value for '${key}'`)
    this.name = 'GitConfigSnapshotKeyNotFoundError'
  }
}

function isConfigGetCommand(args: string[]): boolean {
  return args.length === 3 && args[0] === 'config' && args[1] === '--get'
}

function isConfigListSnapshotCommand(args: string[]): boolean {
  return args.length === 3 && args[0] === 'config' && args[1] === '--list' && args[2] === '-z'
}

function canonicalizeGitConfigLookupKey(key: string): string {
  const parts = key.split('.')
  if (parts.length === 1) {
    return key.toLowerCase()
  }
  const firstPart = parts[0]?.toLowerCase() ?? ''
  const lastPart = parts.at(-1)?.toLowerCase() ?? ''
  return [firstPart, ...parts.slice(1, -1), lastPart].join('.')
}

function parseGitConfigListSnapshot(stdout: string): GitConfigSnapshot {
  const snapshot: GitConfigSnapshot = new Map()
  for (const record of iterateNulDelimitedFields(stdout)) {
    if (!record.trim()) {
      continue
    }

    // Values may contain newlines; only the first separates key and value.
    const separatorIndex = record.indexOf('\n')
    const key = separatorIndex === -1 ? record : record.slice(0, separatorIndex)
    const value = separatorIndex === -1 ? '' : record.slice(separatorIndex + 1)
    const values = snapshot.get(key) ?? []
    values.push(value)
    snapshot.set(key, values)
  }
  return snapshot
}

export function createGitConfigSnapshotRunner(runGit: GitCommandRunner): GitCommandRunner {
  type LoadedSnapshot = { stdout: string; snapshot: GitConfigSnapshot }
  type SnapshotLoadResult = { ok: true; entry: LoadedSnapshot } | { ok: false; error: unknown }
  let snapshotPromise: Promise<SnapshotLoadResult> | null = null
  let loaded: LoadedSnapshot | null = null
  let snapshotFailure: { error: unknown } | null = null

  const readSnapshot = (): Promise<SnapshotLoadResult> => {
    if (loaded) {
      return Promise.resolve({ ok: true, entry: loaded })
    }
    if (snapshotFailure) {
      return Promise.resolve({ ok: false, error: snapshotFailure.error })
    }
    if (!snapshotPromise) {
      // Publish the shared promise before any await so parallel resolvers coalesce.
      try {
        snapshotPromise = runGit(['config', '--list', '-z'])
          .then(({ stdout }): SnapshotLoadResult => {
            loaded = { stdout, snapshot: parseGitConfigListSnapshot(stdout) }
            return { ok: true, entry: loaded }
          })
          .catch((error: unknown): SnapshotLoadResult => {
            // Fall back to real Git this round if snapshot loading fails.
            snapshotFailure = { error }
            snapshotPromise = null
            return { ok: false, error }
          })
      } catch (error: unknown) {
        snapshotFailure = { error }
        snapshotPromise = null
        return Promise.resolve({ ok: false, error })
      }
    }
    return snapshotPromise
  }

  return async (args) => {
    // Share the outer snapshot (and any prior snapshot failure) with nested snapshot runners instead of spawning a second list.
    if (isConfigListSnapshotCommand(args)) {
      const result = await readSnapshot()
      if (!result.ok) {
        throw result.error
      }
      return { stdout: result.entry.stdout }
    }
    if (snapshotFailure || !isConfigGetCommand(args)) {
      return runGit(args)
    }

    const result = await readSnapshot()
    if (!result.ok) {
      return runGit(args)
    }

    const key = args[2] ?? ''
    const values = result.entry.snapshot.get(canonicalizeGitConfigLookupKey(key))
    if (!values?.length) {
      // Missing keys must reject like real config --get; callers branch on rejection.
      throw new GitConfigSnapshotKeyNotFoundError(key)
    }

    // Multivar reads use the last occurrence, matching config --get.
    return { stdout: values.at(-1) ?? '' }
  }
}
import { iterateNulDelimitedFields } from './nul-delimited-fields'
