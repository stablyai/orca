import type {
  HeavyCommandPolicy,
  HeavyCommandPressure,
  HeavyCommandWaitReason
} from './heavy-command-types'

const GIB = 1024 ** 3

function boundedInteger(value: unknown, minimum: number, maximum: number): value is number {
  return (
    typeof value === 'number' && Number.isSafeInteger(value) && value >= minimum && value <= maximum
  )
}

export function defaultHeavyCommandPolicy(totalMemoryBytes: number): HeavyCommandPolicy {
  return {
    enabled: true,
    maxConcurrent: totalMemoryBytes >= 24 * GIB ? 2 : 1,
    minimumAvailableMemoryBytes: Math.floor(
      Math.min(4 * GIB, Math.max(GIB / 2, totalMemoryBytes / 4))
    ),
    minimumFreeDiskBytes: 40 * GIB,
    workerLimit: totalMemoryBytes >= 12 * GIB ? 2 : 1,
    nodeHeapMiB: Math.min(2048, Math.max(256, Math.floor(totalMemoryBytes / (4 * 1024 ** 2)))),
    revision: '0'
  }
}

export function isHeavyCommandPolicy(value: unknown): value is HeavyCommandPolicy {
  return (
    typeof value === 'object' &&
    value !== null &&
    'enabled' in value &&
    typeof value.enabled === 'boolean' &&
    'maxConcurrent' in value &&
    boundedInteger(value.maxConcurrent, 1, 8) &&
    'minimumAvailableMemoryBytes' in value &&
    boundedInteger(value.minimumAvailableMemoryBytes, 0, 1024 * GIB) &&
    'minimumFreeDiskBytes' in value &&
    boundedInteger(value.minimumFreeDiskBytes, 0, 1024 * 1024 * GIB) &&
    'workerLimit' in value &&
    boundedInteger(value.workerLimit, 1, 8) &&
    'nodeHeapMiB' in value &&
    boundedInteger(value.nodeHeapMiB, 256, 65536) &&
    'revision' in value &&
    typeof value.revision === 'string' &&
    /^\d{1,16}$/.test(value.revision) &&
    Number.isSafeInteger(Number(value.revision))
  )
}

export function heavyCommandWaitReason(
  policy: HeavyCommandPolicy,
  pressure: HeavyCommandPressure,
  runningCount: number
): HeavyCommandWaitReason | null {
  if (!policy.enabled) {
    return null
  }
  if (pressure.availableMemoryBytes === null || pressure.freeDiskBytes === null) {
    return 'unavailable'
  }
  if (pressure.freeDiskBytes < policy.minimumFreeDiskBytes) {
    return 'disk'
  }
  if (pressure.availableMemoryBytes < policy.minimumAvailableMemoryBytes) {
    return 'memory'
  }
  if (
    pressure.swapKind === 'commit' &&
    pressure.swapFreeBytes !== null &&
    pressure.swapFreeBytes < policy.minimumAvailableMemoryBytes
  ) {
    return 'swap'
  }
  if (
    pressure.compressedMemoryBytes !== null &&
    pressure.compressedMemoryBytes > pressure.totalMemoryBytes / 2 &&
    pressure.swapTotalBytes !== null &&
    pressure.swapTotalBytes > 0 &&
    pressure.swapFreeBytes !== null &&
    pressure.swapFreeBytes < GIB / 2
  ) {
    return 'swap'
  }
  return runningCount >= policy.maxConcurrent ? 'capacity' : null
}
