export const HEAVY_COMMAND_RUNTIME_CAPABILITY = 'host-heavy-commands-v1'

export type HeavyCommandKind = 'test' | 'build' | 'typecheck' | 'lint' | 'install' | 'emulator'

export type HeavyCommandPolicy = {
  enabled: boolean
  maxConcurrent: number
  minimumAvailableMemoryBytes: number
  minimumFreeDiskBytes: number
  workerLimit: number
  nodeHeapMiB: number
  revision: string
}

export type HeavyCommandPressure = {
  totalMemoryBytes: number
  availableMemoryBytes: number | null
  compressedMemoryBytes: number | null
  swapTotalBytes: number | null
  swapFreeBytes: number | null
  swapKind: 'swap' | 'commit' | null
  vmPressureLevel?: number | null
  freeDiskBytes: number | null
  collectedAt: number
}

export type HeavyCommandWaitReason = 'capacity' | 'memory' | 'swap' | 'disk' | 'unavailable'

export type HeavyCommandJob = {
  id: string
  sequence: number
  ownerPid: number
  ownerStartedAtMs: number | null
  processPid: number | null
  kind: HeavyCommandKind
  label: string
  cwd: string
  agentSessionId: string | null
  terminalHandle: string | null
  queuedAt: number
  startedAt: number | null
  state: 'queued' | 'starting' | 'running' | 'bypassed'
  position: number | null
}

export type HeavyCommandQueueStatus = {
  policy: HeavyCommandPolicy
  pressure: HeavyCommandPressure
  jobs: HeavyCommandJob[]
  occupiedSlots: number
  runningCount: number
  queuedCount: number
  waitReason: HeavyCommandWaitReason | null
}

export type HeavyCommandPolicyUpdate = Omit<HeavyCommandPolicy, 'revision'> & {
  revision: string
}

export function isHeavyCommandKind(value: unknown): value is HeavyCommandKind {
  return (
    value === 'test' ||
    value === 'build' ||
    value === 'typecheck' ||
    value === 'lint' ||
    value === 'install' ||
    value === 'emulator'
  )
}
