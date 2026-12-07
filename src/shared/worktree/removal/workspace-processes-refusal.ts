// Carried as data so a retry can name exactly the processes the user agreed to stop.
export const WORKSPACE_PROCESSES_REFUSAL_KIND = 'worktree_workspace_processes_refused'

export type WorkspaceProcess = {
  pid: number
  /** Verbatim ps lstart on the deleting host; a stop is sent only while it still matches. */
  startedAt: string
  command: string
  /** The scan could not prove which process this is or that it runs in the workspace, so it is never stopped on this refusal's consent. */
  identityUnproven?: true
}

export type WorkspaceProcessIdentity = Pick<WorkspaceProcess, 'pid' | 'startedAt'>

/** A nested delete refused partway: the nested workspace it stopped at, and branches kept by the ones it already deleted. */
export type NestedWorkspaceProcessesRefusal = { childPath?: string; keptBranches: string[] }

export type WorkspaceProcessesRefusal = {
  kind: typeof WORKSPACE_PROCESSES_REFUSAL_KIND
  processes: WorkspaceProcess[]
  nested?: NestedWorkspaceProcessesRefusal
}

/** `all` stops whatever is found when the delete runs (an explicit CLI flag); a list stops only those processes. */
export type StopWorkspaceProcesses = 'all' | WorkspaceProcessIdentity[]

export const MAX_WORKSPACE_PROCESSES = 200
const MAX_NAMED_WORKSPACE_PROCESSES = 5

/** English by default for the CLI and logs; the renderer passes translated labels. */
export function describeWorkspaceProcesses(
  processes: readonly WorkspaceProcess[],
  labels: { unnamed: string; more: (count: number) => string } = {
    unnamed: 'process',
    more: (count) => ` and ${count} more`
  }
): string {
  const named = processes
    .slice(0, MAX_NAMED_WORKSPACE_PROCESSES)
    .map(({ pid, command }) => `${command || labels.unnamed} (pid ${pid})`)
  const more = processes.length - named.length
  return `${named.join(', ')}${more > 0 ? labels.more(more) : ''}`
}

/** Thrown before Orca stops anything, so a refused delete keeps the workspace's terminals and chats. */
export class WorkspaceProcessesRefusedError extends Error {
  readonly data: WorkspaceProcessesRefusal

  /** `message` replaces the default, for callers that add where the refusal happened. */
  constructor(
    processes: WorkspaceProcess[],
    options?: ErrorOptions & { message?: string; nested?: NestedWorkspaceProcessesRefusal }
  ) {
    super(
      options?.message ??
        `Processes outside Orca's terminals are still running in this workspace: ${describeWorkspaceProcesses(processes)}. They can write into the folder while it is deleted, so Orca did not delete it.`,
      options
    )
    this.name = 'WorkspaceProcessesRefusedError'
    // The message counts every process; the data stays within what a reader accepts.
    this.data = {
      kind: WORKSPACE_PROCESSES_REFUSAL_KIND,
      processes: processes.slice(0, MAX_WORKSPACE_PROCESSES),
      ...(options?.nested ? { nested: options.nested } : {})
    }
  }
}

function readWorkspaceProcess(value: unknown): WorkspaceProcess | null {
  if (typeof value !== 'object' || value === null) {
    return null
  }
  if (!('pid' in value) || !('startedAt' in value) || !('command' in value)) {
    return null
  }
  const { pid, startedAt, command } = value
  if (
    typeof pid !== 'number' ||
    !Number.isInteger(pid) ||
    pid <= 0 ||
    typeof startedAt !== 'string' ||
    startedAt.length === 0 ||
    typeof command !== 'string'
  ) {
    return null
  }
  const identityUnproven = 'identityUnproven' in value ? value.identityUnproven : undefined
  if (identityUnproven !== undefined && identityUnproven !== true) {
    return null
  }
  return identityUnproven
    ? { pid, startedAt, command, identityUnproven }
    : { pid, startedAt, command }
}

/** Consent from a refusal: an unproven identity must be refused again, once proven, before it can be stopped. */
export function consentToStop(processes: readonly WorkspaceProcess[]): WorkspaceProcessIdentity[] {
  return processes
    .filter(({ identityUnproven }) => !identityUnproven)
    .map(({ pid, startedAt }) => ({ pid, startedAt }))
}

/** Strict: any malformed entry reads as no refusal, never as consent material. */
export function readWorkspaceProcessesRefusal(data: unknown): WorkspaceProcessesRefusal | null {
  if (typeof data !== 'object' || data === null || !('kind' in data) || !('processes' in data)) {
    return null
  }
  const { kind, processes } = data
  if (
    kind !== WORKSPACE_PROCESSES_REFUSAL_KIND ||
    !Array.isArray(processes) ||
    processes.length === 0 ||
    processes.length > MAX_WORKSPACE_PROCESSES
  ) {
    return null
  }
  const read = processes.map(readWorkspaceProcess)
  const nested = 'nested' in data ? readNestedRefusal(data.nested) : undefined
  if (read.some((entry) => entry === null) || nested === null) {
    return null
  }
  return {
    kind: WORKSPACE_PROCESSES_REFUSAL_KIND,
    processes: read.filter((entry): entry is WorkspaceProcess => entry !== null),
    ...(nested ? { nested } : {})
  }
}

function readNestedRefusal(value: unknown): NestedWorkspaceProcessesRefusal | null {
  if (typeof value !== 'object' || value === null || !('keptBranches' in value)) {
    return null
  }
  const { keptBranches } = value
  const childPath = 'childPath' in value ? value.childPath : undefined
  if (
    !Array.isArray(keptBranches) ||
    !keptBranches.every((branch) => typeof branch === 'string') ||
    (childPath !== undefined && typeof childPath !== 'string')
  ) {
    return null
  }
  return childPath === undefined ? { keptBranches } : { childPath, keptBranches }
}
