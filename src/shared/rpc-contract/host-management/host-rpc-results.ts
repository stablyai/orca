import type { BotRequestUsage } from '../../agent-usage/analytics/bot-request-usage'
import type { HostLoad } from '../../diagnostics/host-load'
import type { MemorySnapshot, StatsSummary } from '../../diagnostics/process-stats-types'
import type { ServerUnsavedFilesResult } from '../../remote-runtime/host-catalog/server-unsaved-files'
import type { MayLack } from '../older-host-reply'

/** What the machine that runs Orca, and its own window, answer about themselves. */
export type HostRpcResults = {
  'desktop.openMobilePairing': { opened: boolean; host: string }
  'desktop.openWindowInBackground': { requested: boolean }
  'diagnostics.hostLoad': HostLoad
  'diagnostics.memory': MayLack<MemorySnapshot, 'processMemoryMetric'>
  'host.gitBash.isAvailable': boolean
  'host.pwsh.isAvailable': boolean
  'host.wsl.isAvailable': boolean
  'host.wsl.listDistros': string[]
  'runtimeEnvironment.reconnectWslHost': { reconnected: boolean }
  'runtimeEnvironment.unsavedFiles': ServerUnsavedFilesResult
  /** `{}` from a host that collects no stats. */
  'stats.summary': StatsSummary | Record<string, never>
  'usage.botRequests': BotRequestUsage
}
