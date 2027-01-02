import type { TuiAgent } from '../../agent-launch/catalog/tui-agent'
import type { AgentSessionModelCatalogResult } from '../../agent-session/agent-session-wire'
import type { GlobalSettings } from '../../settings/global-settings-types'
import type {
  PathSource,
  ShellHydrationFailureReason
} from '../../shell/launch/shell-path-hydration-types'
import type { ProjectLaunchContext } from './preflight-params'

export type ProviderCliStatus = {
  installed: boolean
  authenticated: boolean
  fromWslCache?: boolean
  authRetryAt?: number
  authTimedOut?: boolean
}

export type PreflightStatus = {
  git: {
    installed: boolean
    /** Absent when Git's `--version` output could not be read or the host predates this field. */
    version?: string
    /** The binary the probe ran; absent when an older host does not report it. */
    path?: string
  }
  gh: ProviderCliStatus
  /** Absent on payloads predating GitLab support. */
  glab?: ProviderCliStatus
  bitbucket?: { configured: boolean; authenticated: boolean; account: string | null }
  azureDevOps?: {
    configured: boolean
    authenticated: boolean
    account: string | null
    baseUrl: string | null
    tokenConfigured: boolean
  }
  gitea?: {
    configured: boolean
    authenticated: boolean
    account: string | null
    baseUrl: string | null
    baseUrlFromEnv?: boolean
    tokenConfigured: boolean
    /** The login shell was still starting, so its exports are missing here: ask again. */
    loginShellPending?: boolean
  }
}

export type RefreshAgentsResult = {
  agents: TuiAgent[]
  addedPathSegments: string[]
  /** False means detection used existing PATH after shell failure. */
  shellHydrationOk: boolean
  /** Distinguish shell-hydrated PATH from the packaged seed for missing-agent triage. */
  pathSource: PathSource
  pathFailureReason: ShellHydrationFailureReason
  /** Present on user-initiated refreshes: true when host-native model catalogs were expired. */
  modelCatalogsExpired?: boolean
  /** Availability derivation pass triggered by this refresh, for correlating stream frames. */
  availabilityRevision?: number
}

export type RemoteWindowsTerminalCapabilities = {
  wslAvailable: boolean
  wslDistros: string[]
  pwshAvailable: boolean
  gitBashAvailable: boolean
  hostPlatform: NodeJS.Platform | null
}

export type InstalledCustomCliAgent = {
  id: string
  name: string
}

export type InstalledAgentsReply = {
  agents: TuiAgent[]
  /** Enabled custom CLI agents whose executable is present on this host; older hosts omit it. */
  customCliAgents?: InstalledCustomCliAgent[]
  /** Custom ACP agents whose program is present on this host; older hosts omit it. */
  customAcpAgents?: { id: string; name: string }[]
  /** Unset ones are left out. */
  settings: Partial<Pick<GlobalSettings, 'defaultTuiAgent' | 'disabledTuiAgents'>>
}

export type PreflightRpcResults = {
  'preflight.agentModels': AgentSessionModelCatalogResult
  'preflight.check': PreflightStatus
  /** The launch context answers only a call that names a `project`. */
  'preflight.detectAgents': TuiAgent[] | ProjectLaunchContext
  'preflight.detectRemoteAgents': TuiAgent[]
  'preflight.detectRemoteWindowsTerminalCapabilities': RemoteWindowsTerminalCapabilities
  'preflight.installedAgents': InstalledAgentsReply
  'preflight.refreshAgents': RefreshAgentsResult
}
