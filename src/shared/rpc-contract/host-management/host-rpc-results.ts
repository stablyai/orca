import type { MemorySnapshot, StatsSummary } from '../../diagnostics/process-stats-types'
import type { MayLack } from '../older-host-reply'

/** What the machine that runs Orca, and its own window, answer about themselves. */
export type HostRpcResults = {
  'desktop.openMobilePairing': { opened: boolean; host: string }
  'desktop.openWindowInBackground': { requested: boolean }
  'diagnostics.memory': MayLack<MemorySnapshot, 'processMemoryMetric'>
  'host.gitBash.isAvailable': boolean
  'host.pwsh.isAvailable': boolean
  'host.wsl.isAvailable': boolean
  'host.wsl.listDistros': string[]
  /** `{}` from a host that collects no stats. */
  'stats.summary': StatsSummary | Record<string, never>
}
