import type { FleetHost } from './fleet-dashboard-contract'
import type { HostResourceLevels } from './fleet-host-resource-history-contract'

/** What a set of fleet hosts use together; busy hosts run at least one worker. `resources` sums
 *  only hosts that reported resources, as one host's sample so the host bars can show it. */
export type FleetUsageTotals = {
  hosts: number
  busy: number
  idle: number
  workers: number
  resources: HostResourceLevels
}

export function fleetUsageTotals(hosts: readonly FleetHost[]): FleetUsageTotals {
  let busy = 0
  let workers = 0
  let reported = 0
  let ramTotalMib = 0
  let ramAvailableMib = 0
  let cpuCount = 0
  let load = 0
  let loadCpus = 0
  let disks = 0
  let diskFreeMib = 0
  let diskTotalMib: number | null = 0
  for (const host of hosts) {
    workers += host.load
    if (host.load > 0) {
      busy++
    }
    const res = host.facts?.resources
    if (!res) {
      continue
    }
    reported++
    ramTotalMib += res.ramTotalMib
    ramAvailableMib += res.ramAvailableMib
    cpuCount += res.cpuCount
    if (res.load1 !== null) {
      load += res.load1
      loadCpus += res.cpuCount
    }
    if (res.diskFreeMib !== null) {
      disks++
      diskFreeMib += res.diskFreeMib
      // A volume of unknown size leaves the summed total unknown too.
      diskTotalMib =
        diskTotalMib === null || res.diskTotalMib == null ? null : diskTotalMib + res.diskTotalMib
    }
  }
  return {
    hosts: hosts.length,
    busy,
    idle: hosts.length - busy,
    workers,
    resources: {
      cpuCount: reported === 0 ? null : cpuCount,
      load1: loadCpus > 0 ? load : null,
      // Load is over the cores of hosts that report one, so Windows hosts do not dilute it.
      ...(loadCpus > 0 && loadCpus < cpuCount ? { loadCpuCount: loadCpus } : {}),
      ramTotalMib: reported === 0 ? null : ramTotalMib,
      ramAvailableMib: reported === 0 ? null : ramAvailableMib,
      diskFreeMib: disks === 0 ? null : diskFreeMib,
      diskTotalMib: disks === 0 ? null : diskTotalMib,
      workers,
      maxWorkers: null
    }
  }
}
