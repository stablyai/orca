export type StatsSummary = {
  totalAgentsSpawned: number
  totalPRsCreated: number
  totalAgentTimeMs: number
  // Sourced from aggregates, not the event log, so it survives event trimming.
  firstEventAt: number | null // timestamp of first-ever event, for "tracking since..."
}

/** cpu is percent of a single core — can exceed 100 on multi-core. memory is in bytes. */
export type UsageValues = {
  cpu: number
  memory: number
  /** Separate committed bytes, never a replacement for memory; absent means unknown, not zero. */
  privateMemory?: number
}

/** `footprint` is macOS phys_footprint (Activity Monitor's Memory): private pages plus GPU memory, shared pages excluded. */
export type ProcessMemoryMetric = 'rss' | 'working-set' | 'footprint'

/** Windows private commit charge (PageFileUsage/Private Bytes) includes paged-out memory, unlike working set.
 * It can reveal paging pressure even as resident memory shrinks. Unix snapshots omit this metric. */
export type ProcessCommitMetric = 'private-bytes'

export type HostAvailableMemorySource = 'memory-pressure' | 'proc-meminfo' | 'free-memory'

/** The top-level cpu/memory are the sum of main + renderer + other. */
export type AppMemory = UsageValues & {
  main: UsageValues
  renderer: UsageValues
  other: UsageValues
  /** Oldest-first memory samples (bytes) for the whole Orca app; empty before the first snapshot. */
  history: number[]
}

export type SessionMemory = UsageValues & {
  sessionId: string
  paneKey: string | null
  pid: number
  /** A teammate's terminal's name, which this computer's tabs don't hold; absent for every other. */
  label?: string
}

/** A chat agent's process tree (its CLI and the processes running under it), in its workspace. */
export type ChatAgentMemory = Pick<UsageValues, 'cpu' | 'memory'> & {
  agentSessionId: string
  /** Agent id such as `claude`; clients name it. */
  agent: string
  /** The conversation's name; null until it has one. */
  name: string | null
}

/** One executable's processes across the owner's terminals and chats, e.g. an MCP server each agent starts. */
export type ProgramMemory = {
  /** Executable basename; never a path or command line. */
  name: string
  processes: number
  /** Terminals and chats running at least one of these processes. */
  sessions: number
  memory: number
}

/** The top-level cpu/memory are the sum of sessions and chats. */
export type WorktreeMemory = UsageValues & {
  worktreeId: string
  worktreeName: string
  repoId: string
  repoName: string
  sessions: SessionMemory[]
  /** Absent from older hosts. */
  chats?: ChatAgentMemory[]
  /** Oldest-first memory samples (bytes) for this worktree's tracked subtrees. */
  history: number[]
}

/** A teammate's terminals and chats running on this computer in a shared workspace, one per teammate.
 *  Ids are opaque: a teammate's own workspace key never leaves main. */
export type TeammateMemory = UsageValues & {
  /** The teammate's Orca account. */
  teammateId: string
  /** As their share row names them (name, else email). */
  name: string
  /** `sessionId` is an opaque handle `pty:kill` accepts; `paneKey` is always null. */
  sessions: SessionMemory[]
  chats?: ChatAgentMemory[]
  history: number[]
}

export type HostMemory = {
  totalMemory: number
  /** Immediately free memory reported by Node's host API. */
  freeMemory: number
  /** Memory available without material pressure, or freeMemory when unavailable. */
  availableMemory: number
  availableMemorySource: HostAvailableMemorySource
  /** totalMemory - availableMemory. */
  usedMemory: number
  memoryUsagePercent: number
  cpuCoreCount: number
  loadAverage1m: number
}

export type MemorySnapshot = {
  app: AppMemory
  worktrees: WorktreeMemory[]
  /** Registered terminals omitted from the totals because their PID is unknown. Older hosts omit this field. */
  unattributedTerminalCount?: number
  /** Every agent process outside terminals, including the chats listed under worktrees; absent from older hosts. */
  agentProcesses?: UsageValues
  /** Teammates' usage on this computer, counted in no worktree, app or agentProcesses figure; absent
   *  when no teammate has anything running here. */
  teammates?: TeammateMemory[]
  /** Embedded browser renderer processes (local/remote/SSH tabs, offscreen pages, popups, extensions); absent when none run or on older hosts. */
  browserProcesses?: UsageValues
  /** The executables using the most memory inside the owner's terminals and chats, largest first; absent from
   *  older hosts, when no name is readable, and from terminal-only paired replies that would count chats. */
  programs?: ProgramMemory[]
  host: HostMemory
  /** Per-process byte metric used by app, session, worktree, history, and totalMemory values. */
  processMemoryMetric: ProcessMemoryMetric
  /** Committed-byte metric; absent on older hosts or unsupported captures means unknown, never zero. */
  processCommitMetric?: ProcessCommitMetric
  /** Sum of app + browser processes + agent processes + all tracked worktree sessions + teammates. Percent of a single core, so may exceed 100 on multi-core machines. */
  totalCpu: number
  /** Sum of per-process samples. With rss/working-set, shared pages may repeat, so this can exceed host.totalMemory. */
  totalMemory: number
  /** App, browser-process, agent-process and tracked-worktree committed bytes, present exactly with processCommitMetric; exceeding physical RAM is meaningful. */
  totalPrivateMemory?: number
  collectedAt: number
}
