import {
  getExecutionHostLabel,
  getLocalExecutionHostLabel,
  normalizeExecutionHostId,
  isLocalExecutionHost,
  toSshExecutionHostId,
  type ExecutionHostId
} from '../../execution-host/execution-host'
import type { GlobalSettings } from '../../settings/global-settings-types'
import { getHostDisplayLabelOverrides } from '../../execution-host/host-setting-overrides'

export type HostContextLabelSources = {
  /** Explicit labels (SSH target names and per-host display overrides). */
  hostLabelById?: ReadonlyMap<string, string>
  /** The execution host's platform; clients must not use the device platform. */
  hostPlatform?: NodeJS.Platform | null
}

export function getHostContextLabel(
  hostId: ExecutionHostId,
  sources: HostContextLabelSources = {}
): string {
  const override = sources.hostLabelById?.get(hostId)?.trim()
  if (override) {
    return override
  }
  if (isLocalExecutionHost(hostId)) {
    // Null means unknown paired-host platform; omission uses the desktop process platform.
    if (sources.hostPlatform === null) {
      return 'This computer'
    }
    return sources.hostPlatform !== undefined
      ? getLocalExecutionHostLabel(sources.hostPlatform)
      : getExecutionHostLabel(hostId)
  }
  return getExecutionHostLabel(hostId)
}

/** Accept raw SSH target IDs and canonical ssh: IDs emitted by different protocol versions. */
export function sshTargetSummaryHostId(targetId: string): ExecutionHostId {
  return normalizeExecutionHostId(targetId) ?? toSshExecutionHostId(targetId)
}

export function buildHostLabelById(args: {
  sshTargets: readonly { id: string; label: string }[]
  hostSettingOverrides: unknown
}): Map<ExecutionHostId, string> {
  const labels = new Map<ExecutionHostId, string>()
  for (const target of args.sshTargets) {
    const label = target.label.trim()
    if (!target.id.trim() || !label) {
      continue
    }
    labels.set(sshTargetSummaryHostId(target.id), label)
  }
  const overrides =
    args.hostSettingOverrides && typeof args.hostSettingOverrides === 'object'
      ? getHostDisplayLabelOverrides({
          hostSettingOverrides: args.hostSettingOverrides as GlobalSettings['hostSettingOverrides']
        })
      : new Map<ExecutionHostId, string>()
  for (const [hostId, label] of overrides) {
    const normalized = normalizeExecutionHostId(hostId) ?? toSshExecutionHostId(hostId)
    if (normalized) {
      labels.set(normalized, label)
    }
  }
  return labels
}

export function getMixedHostContextLabels<T>(
  items: readonly T[],
  args: {
    getHostId: (item: T) => ExecutionHostId
    getIdentity: (item: T) => string
    sources?: HostContextLabelSources
  }
): Map<string, string> | undefined {
  // Detect multiple hosts first; single-host installs need no per-row label map.
  let firstHostId: ExecutionHostId | undefined
  let isMixed = false
  for (const item of items) {
    const hostId = args.getHostId(item)
    if (firstHostId === undefined) {
      firstHostId = hostId
      continue
    }
    if (hostId !== firstHostId) {
      isMixed = true
      break
    }
  }
  if (!isMixed) {
    return undefined
  }
  const hostIds = items.map((item) => args.getHostId(item))
  // An unlabelled row reads as the majority host, so only off-majority rows need a pill.
  const majorityHostId = getUniqueMostCommonHostId(hostIds)
  const labelsByIdentity = new Map<string, string>()
  for (let i = 0; i < items.length; i += 1) {
    const hostId = hostIds[i]
    if (hostId === majorityHostId) {
      continue
    }
    labelsByIdentity.set(args.getIdentity(items[i]), getHostContextLabel(hostId, args.sources))
  }
  return labelsByIdentity
}

/** Undefined on a tie for most common, so no row is left ambiguous. */
function getUniqueMostCommonHostId(
  hostIds: readonly ExecutionHostId[]
): ExecutionHostId | undefined {
  const countByHostId = new Map<ExecutionHostId, number>()
  for (const hostId of hostIds) {
    countByHostId.set(hostId, (countByHostId.get(hostId) ?? 0) + 1)
  }
  let mostCommonHostId: ExecutionHostId | undefined
  let mostCommonCount = 0
  let isTied = false
  for (const [hostId, count] of countByHostId) {
    if (count > mostCommonCount) {
      mostCommonHostId = hostId
      mostCommonCount = count
      isTied = false
    } else if (count === mostCommonCount) {
      isTied = true
    }
  }
  return isTied ? undefined : mostCommonHostId
}
