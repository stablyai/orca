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
    nodeHeapMiB: Math.min(4096, Math.max(256, Math.floor(totalMemoryBytes / (4 * 1024 ** 2)))),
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

export function heavyCommandRequiredAvailableMemoryBytes(
  policy: HeavyCommandPolicy,
  occupiedSlots: number
): number {
  const activeSlots = Math.max(0, occupiedSlots)
  const perSlotReserve = Math.min(2 * GIB, Math.floor(policy.minimumAvailableMemoryBytes / 2))
  return policy.minimumAvailableMemoryBytes + activeSlots * perSlotReserve
}

export function heavyCommandWaitReason(
  policy: HeavyCommandPolicy,
  pressure: HeavyCommandPressure,
  occupiedSlots: number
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
  const requiredAvailableMemoryBytes = heavyCommandRequiredAvailableMemoryBytes(
    policy,
    occupiedSlots
  )
  if (pressure.availableMemoryBytes < requiredAvailableMemoryBytes) {
    return 'memory'
  }
  // Rely on kernel VM pressure when available (macOS); cold swap and pre-growth swapFree false-positive at normal level.
  if (pressure.vmPressureLevel != null) {
    if (pressure.vmPressureLevel >= 2) {
      return 'swap'
    }
  } else if (
    pressure.swapKind === 'swap' &&
    pressure.totalMemoryBytes > 0 &&
    pressure.swapTotalBytes !== null &&
    pressure.swapTotalBytes > 0 &&
    pressure.swapFreeBytes !== null
  ) {
    const swapUsedBytes = Math.max(0, pressure.swapTotalBytes - pressure.swapFreeBytes)
    const compressedAndSwapBytes = (pressure.compressedMemoryBytes ?? 0) + swapUsedBytes
    if (
      swapUsedBytes >= pressure.totalMemoryBytes ||
      (pressure.swapFreeBytes < GIB / 2 && compressedAndSwapBytes > pressure.totalMemoryBytes / 2)
    ) {
      return 'swap'
    }
  }
  if (
    pressure.swapKind === 'commit' &&
    pressure.swapFreeBytes !== null &&
    pressure.swapFreeBytes < requiredAvailableMemoryBytes
  ) {
    return 'swap'
  }
  return occupiedSlots >= policy.maxConcurrent ? 'capacity' : null
}
