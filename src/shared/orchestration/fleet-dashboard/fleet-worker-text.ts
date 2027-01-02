import { formatMib } from '../hosts/host-resources-contract'
import { formatHostRamShort, hostCpuLoadPercent } from '../hosts/host-usage-numbers'
import type {
  FleetHost,
  FleetHostWorker,
  FleetWorkerAccount,
  FleetWorkerAccountName
} from './fleet-dashboard-contract'
import type { FleetTranslate } from './fleet-dashboard-text'
import { fleetAgentActivityLabel } from './fleet-host-agents'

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

/** An account by the name its owner gave it, else its place in the list; never its email. */
export function fleetAccountName(t: FleetTranslate, account: FleetWorkerAccountName): string {
  if (account.name) {
    return account.name
  }
  return account.ordinal !== null
    ? t('fleet.worker.accountOrdinal', 'Account {{n}}', { n: account.ordinal })
    : t('fleet.worker.accountSystem', 'System default')
}

/** Which coordinator account a worker runs on, and whether it follows a switch or stays. */
export function fleetWorkerAccountText(t: FleetTranslate, account: FleetWorkerAccount): string {
  const name = fleetAccountName(t, account)
  if (account.limitedUntil !== undefined) {
    return t('fleet.worker.accountLimited', '{{account}} at its usage limit', { account: name })
  }
  if (account.offSelected) {
    return t('fleet.worker.accountOld', 'still on {{account}}, not your selected account', {
      account: name
    })
  }
  return account.followsSelected
    ? t('fleet.worker.accountFollows', 'on {{account}} (follows your selection)', { account: name })
    : t('fleet.worker.accountKept', 'on {{account}}', { account: name })
}

/** "Continue on <account>": resumes a limited worker on another saved account. */
export function fleetContinueOnLabel(t: FleetTranslate, account: FleetWorkerAccountName): string {
  return t('fleet.worker.continueOn', 'Continue on {{account}}', {
    account: fleetAccountName(t, account)
  })
}
