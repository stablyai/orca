import type { HostResources } from './host-resources-contract'

/** One-minute load per CPU as a percent; null where the OS reports no load average (Windows). */
export function hostCpuLoadPercent(resources: HostResources): number | null {
  if (resources.load1 === null || resources.cpuCount <= 0) {
    return null
  }
  return Math.round((resources.load1 / resources.cpuCount) * 100)
}

export function hostRamUsedMib(resources: HostResources): number {
  return Math.max(0, resources.ramTotalMib - resources.ramAvailableMib)
}

/** "9.1/16 GiB", "1.2/3.8 GiB": short enough for a status line; small totals keep a decimal. */
export function formatHostRamShort(resources: HostResources): string {
  const used = (hostRamUsedMib(resources) / 1024).toFixed(1)
  const totalGib = resources.ramTotalMib / 1024
  const total = totalGib < 10 ? totalGib.toFixed(1) : String(Math.round(totalGib))
  return `${used}/${total} GiB`
}
