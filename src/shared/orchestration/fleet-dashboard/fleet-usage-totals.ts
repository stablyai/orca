import { hostRamUsedMib } from '../hosts/host-usage-numbers'
import type { FleetHost } from './fleet-dashboard-contract'

/** What a set of fleet hosts use together; busy hosts run at least one worker. RAM and CPU count
 *  only hosts that reported resources. */
export type FleetUsageTotals = {
  hosts: number
  busy: number
  idle: number
  workers: number
  ramUsedMib: number
  ramTotalMib: number
  cpuCount: number
  /** Summed one-minute load over summed CPUs; null when none reported a load. */
  cpuPercent: number | null
}

export function fleetUsageTotals(hosts: readonly FleetHost[]): FleetUsageTotals {
  let busy = 0
  let workers = 0
  let ramUsedMib = 0
  let ramTotalMib = 0
  let cpuCount = 0
  let load = 0
  let loadCpus = 0
  for (const host of hosts) {
    workers += host.load
    if (host.load > 0) {
      busy++
    }
    const res = host.facts?.resources
    if (!res) {
      continue
    }
    ramUsedMib += hostRamUsedMib(res)
    ramTotalMib += res.ramTotalMib
    cpuCount += res.cpuCount
    if (res.load1 !== null) {
      load += res.load1
      loadCpus += res.cpuCount
    }
  }
  return {
    hosts: hosts.length,
    busy,
    idle: hosts.length - busy,
    workers,
    ramUsedMib,
    ramTotalMib,
    cpuCount,
    cpuPercent: loadCpus > 0 ? Math.round((load / loadCpus) * 100) : null
  }
}
