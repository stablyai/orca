import { WorkspaceCopyError } from './workspace-copy-errors'
import type { HostProcess, WorkspaceCopyHost } from './workspace-copy-host'
import { normalizePath, samePath } from './workspace-copy-source'
import type { WorkspaceCopyHolder, WorkspaceCopyHolderConsent } from './workspace-copy-types'
import { escapeRegex } from '../../text/regex-escaping'

const PROJECT_PATH_ARG = /-projectpath\s+(?:"([^"]+)"|(\S+))/i
// ps joins argv with spaces and drops quotes, so an unquoted path runs up to the next option.
const UNQUOTED_PROJECT_PATH_ARG = /-projectpath\s+(?:"([^"]+)"|(.+?)(?=\s+-[A-Za-z]|\s*$))/i
// The editor binary inside Unity.app on macOS, or Hub's `<version>/Editor/Unity` on Linux.
const POSIX_UNITY_EDITOR = /\/(Contents\/MacOS|Editor)\/Unity(\s|$)/

function unityEditorProjectArg(p: HostProcess): RegExpExecArray | null {
  if (p.name.toLowerCase() === 'unity.exe') {
    return PROJECT_PATH_ARG.exec(p.commandLine)
  }
  return POSIX_UNITY_EDITOR.test(p.commandLine)
    ? UNQUOTED_PROJECT_PATH_ARG.exec(p.commandLine)
    : null
}

/** Removal must not read a failed scan as "nothing holds the copy"; creation only warns, so it carries on. */
function unlisted(root: string, error: unknown): WorkspaceCopyError {
  const why = error instanceof Error ? error.message : String(error)
  return new WorkspaceCopyError(
    'refused',
    `Could not list the programs that have ${root} open (${why}), so nothing was deleted. Try again.`
  )
}

async function processes(
  host: WorkspaceCopyHost,
  strictRoot: string | null = null
): Promise<HostProcess[]> {
  try {
    return (await host.listProcesses?.()) ?? []
  } catch (error) {
    if (strictRoot !== null) {
      throw unlisted(strictRoot, error)
    }
    // Why: the process table only adds warnings and names; never block a copy on it.
    return []
  }
}

/** Unity projects among `projects` that a running editor has open. */
export async function unityProjectsOpenInEditor(
  host: WorkspaceCopyHost,
  projects: readonly string[]
): Promise<string[]> {
  const open = (await processes(host))
    .map(unityEditorProjectArg)
    .filter((match) => match !== null)
    .map((match) => normalizePath((match[1] ?? match[2]).trim()))
  return projects.filter((project) => open.some((path) => samePath(path, project)))
}

async function folderHolders(
  host: WorkspaceCopyHost,
  root: string,
  strict: boolean
): Promise<ReadonlyMap<number, string>> {
  try {
    return (await host.listFolderHolders?.(root)) ?? new Map()
  } catch (error) {
    if (strict) {
      throw unlisted(root, error)
    }
    return new Map()
  }
}

// Ending Explorer or Finder takes the desktop with it; the user closes its window instead.
const NEVER_ENDED = new Set(['explorer.exe', 'finder'])

/**
 * Programs holding `root`: a handle open in its folder (a shell or agent working there, an
 * Explorer window, a watcher) or a path inside it on the command line (editors, Unity).
 * Orca's own processes are left out unless `includeOrca`: removal closes the copy's terminals itself.
 * With `strict`, a scan that fails throws instead of reporting no holders.
 */
export async function processesUnder(
  host: WorkspaceCopyHost,
  root: string,
  { includeOrca = false, strict = false }: { includeOrca?: boolean; strict?: boolean } = {}
): Promise<WorkspaceCopyHolder[]> {
  const needle = normalizePath(root).toLowerCase().replaceAll('/', '\\')
  // Why both boundaries: `D:\ws.wt\copy-1` must not match `D:\ws.wt\copy-10`, nor `/Users/a/ws.wt/one`
  // match `/backup/Users/a/ws.wt/one`. A drive letter needs only a non-name character before it.
  const start = /^[a-z]:/.test(needle)
    ? '(?<![a-z0-9])'
    : String.raw`(?:(?<=^|[\s"'=:,;])|(?<=file:\\\\))`
  const mentions = new RegExp(`${start}${escapeRegex(needle)}(?=$|[\\\\"'\\s])`)
  const [table, held] = await Promise.all([
    processes(host, strict ? root : null),
    folderHolders(host, root, strict)
  ])
  return table
    .filter(
      (p) =>
        p.pid !== process.pid &&
        (includeOrca || !p.ownedByOrca) &&
        (held.has(p.pid) || mentions.test(p.commandLine.toLowerCase().replaceAll('/', '\\')))
    )
    .map((p) => ({
      pid: p.pid,
      name: p.name,
      commandLine: p.commandLine,
      startedAt: p.startedAt ?? null,
      parentPid: p.parentPid ?? null,
      heldFolder: held.get(p.pid) ?? null,
      // An empty command line means the process refused a query handle, so it cannot be ended either;
      // without a start time a reused pid cannot be told apart from it.
      canEnd: p.commandLine !== '' && p.startedAt != null && !NEVER_ENDED.has(p.name.toLowerCase())
    }))
}

export function processLabel(holder: Pick<WorkspaceCopyHolder, 'name' | 'pid'>): string {
  return `${holder.name} (pid ${holder.pid})`
}

export function isConsentedHolder(
  holder: WorkspaceCopyHolder,
  consents: readonly WorkspaceCopyHolderConsent[] | undefined
): boolean {
  return (consents ?? []).some(
    (consent) => consent.pid === holder.pid && consent.startedAt === holder.startedAt
  )
}

/**
 * Ends the holders of `root` the user agreed to end (the host re-checks each is the same process),
 * then looks again. Returns every program still holding it, agreed to or not: on macOS and Linux
 * nothing else stops removal from deleting a folder a program works in. Throws when it cannot look.
 */
export async function endConsentedHoldersAndRecheck(
  host: WorkspaceCopyHost,
  root: string,
  consents: readonly WorkspaceCopyHolderConsent[]
): Promise<WorkspaceCopyHolder[]> {
  if (host.endProcess && consents.length > 0) {
    for (const holder of await processesUnder(host, root, { strict: true })) {
      if (holder.canEnd !== false && isConsentedHolder(holder, consents)) {
        await host.endProcess(holder)
      }
    }
  }
  return processesUnder(host, root, { strict: true })
}
