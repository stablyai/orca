import { parseTaggedOutput, type P4Record } from '../p4-tagged-output'
import { WorkspaceCopyError } from './workspace-copy-errors'
import type { WorkspaceCopyHost } from './workspace-copy-host'

/** Client-relative path (keyed by clientPathKey) -> its spelling and a value. */
export type ClientPathMap = Map<string, { rel: string; value: string }>

/** Key for a client-relative path: case-folded on Windows and macOS volumes, as spelled on Linux, where Foo.txt and foo.txt are two files. */
export function clientPathKey(rel: string): string {
  return process.platform === 'linux' ? rel : rel.toLowerCase()
}

export const OPEN_FOR_NEW_FILE = new Set(['add', 'branch', 'move/add', 'import'])

export function unescapeP4Path(path: string): string {
  return path
    .replaceAll('%40', '@')
    .replaceAll('%23', '#')
    .replaceAll('%2A', '*')
    .replaceAll('%25', '%')
}

export async function p4OrThrow(
  host: WorkspaceCopyHost,
  args: readonly string[],
  cwd: string,
  input?: string
): Promise<string> {
  const result = await host.p4(args, { cwd, input })
  if (result.code !== 0) {
    const detail = [result.stderr.trim(), result.stdout.trim()].filter(Boolean).join(' ')
    throw new WorkspaceCopyError('perforce', `p4 ${args.join(' ')} failed: ${detail}`)
  }
  return result.stdout
}

// Messages p4 exits non-zero with that still mean "nothing to list".
const EMPTY_ANSWER = /no such file|file\(s\) not (on|in) client|has no parent/i

/** Throws when p4 fails: a failed query read as empty would say a client is gone and skip removal's checks. */
export async function p4Tagged(
  host: WorkspaceCopyHost,
  args: readonly string[],
  cwd: string
): Promise<P4Record[]> {
  const result = await host.p4(['-ztag', ...args], { cwd })
  if (result.code !== 0 && !EMPTY_ANSWER.test(result.stderr)) {
    const detail = [result.stderr.trim(), result.stdout.trim()].filter(Boolean).join(' ')
    throw new WorkspaceCopyError('perforce', `p4 ${args.join(' ')} failed: ${detail}`)
  }
  return parseTaggedOutput(result.stdout)
}

export async function findClient(
  host: WorkspaceCopyHost,
  client: string,
  cwd: string
): Promise<P4Record | null> {
  const records = await p4Tagged(host, ['clients', '-E', client], cwd)
  return records.find((record) => record.client?.toLowerCase() === client.toLowerCase()) ?? null
}

export async function listClientsWithPrefix(
  host: WorkspaceCopyHost,
  prefix: string,
  cwd: string
): Promise<P4Record[]> {
  const output = await p4OrThrow(host, ['-ztag', 'clients', '-E', `${prefix}*`], cwd)
  const lower = prefix.toLowerCase()
  return parseTaggedOutput(output).filter((record) =>
    record.client?.toLowerCase().startsWith(lower)
  )
}

export async function findStream(
  host: WorkspaceCopyHost,
  stream: string,
  cwd: string
): Promise<P4Record | null> {
  const records = await p4Tagged(host, ['streams', stream], cwd)
  return records.find((record) => record.Stream?.toLowerCase() === stream.toLowerCase()) ?? null
}

export async function openedRecords(
  host: WorkspaceCopyHost,
  client: string,
  cwd: string
): Promise<P4Record[]> {
  const result = await host.p4(['-ztag', '-c', client, 'opened', '-C', client], { cwd })
  if (result.code !== 0 && !/not opened/i.test(result.stderr)) {
    throw new WorkspaceCopyError(
      'perforce',
      `p4 opened -C ${client} failed: ${result.stderr.trim()}`
    )
  }
  return parseTaggedOutput(result.stdout).filter((record) => record.clientFile)
}

export async function pendingChanges(
  host: WorkspaceCopyHost,
  client: string,
  cwd: string
): Promise<{ change: number; description: string }[]> {
  const records = await p4Tagged(host, ['changes', '-l', '-s', 'pending', '-c', client], cwd)
  return records
    .filter((record) => record.change)
    .map((record) => ({
      change: Number(record.change),
      description: (record.desc ?? '').trim()
    }))
}

export async function shelvedFileCount(
  host: WorkspaceCopyHost,
  change: number,
  cwd: string
): Promise<number> {
  const records = await p4Tagged(host, ['describe', '-S', '-s', String(change)], cwd)
  return records.reduce(
    (count, record) => count + Object.keys(record).filter((k) => /^depotFile\d*$/.test(k)).length,
    0
  )
}

export async function submittedChangeCount(
  host: WorkspaceCopyHost,
  stream: string,
  cwd: string
): Promise<number> {
  const records = await p4Tagged(host, ['changes', '-m1', '-s', 'submitted', `${stream}/...`], cwd)
  return records.filter((record) => record.change).length
}

/**
 * `p4 istat` of a stream against its parent: `toParent` when the stream has work the parent lacks,
 * `fromParent` the other way. Files only, as copy-up copies. Null when the server names no parent.
 */
export async function streamIntegrationState(
  host: WorkspaceCopyHost,
  stream: string,
  cwd: string
): Promise<{ parent: string; toParent: boolean; fromParent: boolean } | null> {
  const record = (await p4Tagged(host, ['istat', '-a', '-Af', stream], cwd)).find((r) => r.stream)
  return record?.parent
    ? {
        parent: record.parent,
        toParent: record.integToParent === 'true',
        fromParent: record.integFromParent === 'true'
      }
    : null
}

/** Reads `value` (a `-F` format) for every have-revision of `client` as one line per file. */
async function readClientPathMap(
  host: WorkspaceCopyHost,
  client: string,
  cwd: string,
  args: readonly string[],
  value: string
): Promise<ClientPathMap> {
  const prefix = `//${client}/`.toLowerCase()
  const result = await host.p4(['-ztag', '-F', `%clientFile%|${value}`, '-c', client, ...args], {
    cwd
  })
  const tolerated = /file\(s\) not on client|no such file|not in client view/i
  if (result.code !== 0 && !tolerated.test(result.stderr)) {
    throw new WorkspaceCopyError('perforce', `p4 ${args[0]} failed: ${result.stderr.trim()}`)
  }
  const map: ClientPathMap = new Map()
  for (const line of result.stdout.split(/\r?\n/)) {
    const bar = line.lastIndexOf('|')
    if (bar <= 0 || !line.toLowerCase().startsWith(prefix)) {
      continue
    }
    const rel = unescapeP4Path(line.slice(prefix.length, bar))
    map.set(clientPathKey(rel), { rel, value: line.slice(bar + 1).trim() })
  }
  return map
}

export function haveRevisions(
  host: WorkspaceCopyHost,
  client: string,
  cwd: string
): Promise<ClientPathMap> {
  return readClientPathMap(host, client, cwd, ['have', `//${client}/...`], '%haveRev%')
}

/**
 * The server's digest and file type of each have revision, or '' without a digest; compares two
 * workspaces without reading their files. The type matters too: +x, +w or text vs binary change
 * the synced file even when the depot content is the same.
 */
export async function haveDigests(
  host: WorkspaceCopyHost,
  client: string,
  cwd: string
): Promise<ClientPathMap> {
  // -Op prints clientFile in //client/ syntax; without it the paths are host paths and nothing matches.
  const args = ['fstat', '-Olp', '-T', 'clientFile,digest,headType', `//${client}/...#have`]
  const map = await readClientPathMap(host, client, cwd, args, '%digest% %headType%')
  for (const entry of map.values()) {
    // Why: a missing digest leaves only the type, which must not compare equal to another's.
    entry.value = entry.value.includes(' ') ? entry.value : ''
  }
  if (map.size === 0) {
    // Why: an empty map would read as "nothing differs" and leave the copy silently wrong.
    throw new WorkspaceCopyError(
      'perforce',
      `p4 fstat returned no have-list for ${client}; the copy cannot be matched to its stream.`
    )
  }
  return map
}

/**
 * `sync -f` of each spec (one per stdin line). With `tolerated`, any other stderr line fails it
 * (p4 exits 0 on most per-file errors); without, a non-zero exit does.
 */
export async function forceSync(
  host: WorkspaceCopyHost,
  client: string,
  cwd: string,
  specs: readonly string[],
  tolerated?: RegExp
): Promise<string> {
  if (specs.length === 0) {
    return ''
  }
  const quiet = tolerated ? [] : ['-q']
  const result = await host.p4(['-x', '-', ...quiet, '-c', client, 'sync', '-f'], {
    cwd,
    input: `${specs.join('\n')}\n`
  })
  const lines = result.stderr.split(/\r?\n/).filter((line) => line.trim())
  const unexpected = tolerated ? lines.filter((line) => !tolerated.test(line)) : lines
  // Why null too: a p4 stopped by a signal exits with no code and usually no stderr.
  if (result.code === null || (tolerated ? unexpected.length > 0 : result.code !== 0)) {
    const detail = unexpected.join(' ') || `p4 exited ${result.code ?? 'before it finished'}`
    throw new WorkspaceCopyError('perforce', `p4 sync -f failed: ${detail}`)
  }
  return result.stdout
}
