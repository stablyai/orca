import { formatMib } from '../hosts/host-resources-contract'
import { formatHostRamShort, hostCpuLoadPercent } from '../hosts/host-usage-numbers'
import type { FleetHost, FleetHostWorker } from './fleet-dashboard-contract'
import type { FleetTranslate } from './fleet-dashboard-text'
import { fleetAgentActivityLabel } from './fleet-host-agents'

/** A host's room in one line: free RAM, load on CPUs, free disk; null before it reported any. */
export function fleetResourceLine(t: FleetTranslate, host: FleetHost): string | null {
  const res = host.facts?.resources ?? null
  if (!res) {
    return null
  }
  const parts = [
    t('fleet.host.freeOf', '{{free}} free of {{total}}', {
      free: formatMib(res.ramAvailableMib),
      total: formatMib(res.ramTotalMib)
    }),
    t('fleet.host.cpuText', 'load {{load}} on {{cpus}} CPUs', {
      load: res.load1?.toFixed(1) ?? t('fleet.notAvailable', 'not available'),
      cpus: res.cpuCount
    })
  ]
  if (res.diskFreeMib !== null) {
    parts.push(t('fleet.tree.diskFree', '{{free}} disk free', { free: formatMib(res.diskFreeMib) }))
  }
  return parts.join(' · ')
}

/** A host's usage as the status bar shows it: CPU load, RAM used of total, free disk; null before
 *  it reported any. */
export function fleetUsageLine(t: FleetTranslate, host: FleetHost): string | null {
  const res = host.facts?.resources ?? null
  if (!res) {
    return null
  }
  const cpu = hostCpuLoadPercent(res)
  return [
    cpu === null ? null : t('fleet.usage.cpu', 'CPU {{value}}%', { value: cpu }),
    t('fleet.usage.ram', 'RAM {{value}}', { value: formatHostRamShort(res) }),
    res.diskFreeMib === null
      ? null
      : t('fleet.tree.diskFree', '{{free}} disk free', { free: formatMib(res.diskFreeMib) })
  ]
    .filter((part): part is string => part !== null)
    .join(' · ')
}

/** Workers running there, against its cap when one is set. */
export function fleetWorkersText(t: FleetTranslate, host: FleetHost): string {
  return host.maxWorkers !== null
    ? t('fleet.tree.workersOf', '{{n}} of {{max}} workers', { n: host.load, max: host.maxWorkers })
    : t('fleet.tree.workers', '{{n}} workers', { n: host.load })
}

/** A placed worker's agent and state; a coordinator older than `activity` says only the agent. */
export function fleetWorkerStateText(t: FleetTranslate, worker: FleetHostWorker): string {
  const na = t('fleet.notAvailable', 'not available')
  if (worker.activity === undefined) {
    return worker.agent ?? na
  }
  const state =
    worker.activity === null
      ? na
      : worker.activity === 'stopped'
        ? t('fleet.agents.stateStopped', 'stopped')
        : fleetAgentActivityLabel(t, worker.activity)
  return worker.agent ? `${worker.agent} · ${state}` : state
}
