import type { HostResources } from './host-resources-contract'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function finiteOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null
}

/** The host's reported capacity, or null when it sent none or a malformed one (never trusted). */
export function parseHostResources(value: unknown): HostResources | null {
  if (!isRecord(value)) {
    return null
  }
  const ramTotalMib = finiteOrNull(value.ramTotalMib)
  const ramAvailableMib = finiteOrNull(value.ramAvailableMib)
  const cpuCount = finiteOrNull(value.cpuCount)
  if (ramTotalMib === null || ramAvailableMib === null || cpuCount === null || ramTotalMib === 0) {
    return null
  }
  return {
    ramTotalMib,
    ramAvailableMib: Math.min(ramAvailableMib, ramTotalMib),
    cpuCount,
    load1: finiteOrNull(value.load1),
    diskFreeMib: finiteOrNull(value.diskFreeMib),
    diskTotalMib: finiteOrNull(value.diskTotalMib),
    pnpmStore: value.pnpmStore === true
  }
}
