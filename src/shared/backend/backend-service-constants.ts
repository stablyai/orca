import type { TerminalViewAttributes } from '../terminal/protocol/queries/terminal-view-attributes'
import type { OrcaRootTrace } from '../agent-hook-listener/configuration/orca-root-trace-read'
import type { BackendWindowRestore } from './backend-window-host-contract'
import type { AutomationRunUsage } from '../automations/history/automation-run'
export const BACKEND_MAIN_WINDOW_LOADED = 'runtime-window-loaded'
import {
  DEFAULT_CHANNEL_BUCKET,
  defaultBackendRpcChannel,
  type BackendChannelLimits
} from './backend-port-rpc-limits'

export const BACKEND_BROWSER_ROWS = 'runtime-browser-rows'
export const BACKEND_PROFILE_OWNER = 'runtime-profile-owner'
export const BACKEND_DOCUMENT_OPEN = 'runtime-cleanup.open'
export const BACKEND_PORT_REQUEST = 'backend:connect'
export const BACKEND_PORT_DELIVERY = 'backend:port'
export const BACKEND_CONNECTION_CHANGED = 'backend:connectionChanged'
export const BACKEND_STALL_REPORT = 'backend:stallReport'
export const BACKEND_AWAY_CHANGED = 'backend:awayChanged'
export const BACKEND_AWAY_READ = 'backend:awayRead'
export const BACKEND_AWAY_RETRY = 'backend:awayRetry'
export const BACKEND_UTILITY_PROCESS_NAME = 'Orca backend'
export const BACKEND_PUBLIC_USAGE_METHOD = 'usage.public'

export type BackendConnectionPurpose = 'demand' | 'recovery'
export type BackendSupervisorRole = 'usage' | 'runtime'
type BackendConnectionPhase = 'stopped' | 'starting' | 'ready' | 'reconnecting' | 'unavailable'
export type BackendConnectionState = {
  connected: boolean
  unavailable: boolean
  phase: BackendConnectionPhase
  incarnation: string | null
}
export type BackendStartupProgressMessage = {
  type: 'startup-progress'
  incarnation: string
  stage: string
}
export type BackendDocumentRole = 'main' | 'space' | 'popout'
export type BackendDocumentWindowKind =
  | 'main'
  | 'project'
  | 'bot'
  | 'workspace'
  | 'tab'
  | 'dashboard'
  | 'space'
export type BackendDocumentAdmission = {
  type: 'client'
  incarnation: string
  document: {
    id: string
    documentId?: string
    role: BackendDocumentRole
    kind: BackendDocumentWindowKind
    windowId: number
    webContentsId: number
    windowKey: string
    trust: 'full' | 'companion'
  }
}
export type BackendDocumentBinding = BackendDocumentAdmission['document'] & {
  incarnation: string
}
export type BackendDocumentRetirement = {
  type: 'retire'
  document: string
  reason: 'replaced' | 'closed'
}
export type BackendPortDelivery = {
  token: string
  incarnation?: string
  error?: string
  fatal?: boolean
}
export type BackendConnectionStatus = { connected: boolean; unavailable?: boolean }
type BackendConnectionDetail = { initial?: boolean; unavailable?: boolean }
export type BackendConnectionListener = (
  connected: boolean,
  detail?: BackendConnectionDetail
) => void

export type UsageProviderKey = 'claudeUsage' | 'codexUsage' | 'openCodeUsage' | 'museUsage'
export type UsageCall = {
  method: string
  params?: unknown
}
type BackendService = 'usage' | 'runtime'

export type BackendDesktopOwner = {
  pid: number
  startTicks: string
  pidNamespace: string
  socketPath?: string
}

export type BackendBootstrap = {
  protocol: 1
  requiredCapabilities: string[]
  services: BackendService[]
  build: string
  paths: {
    userData: string
  }
  appPath: string
  isPackaged: boolean
  desktopPid?: number
  systemPrefersDark?: boolean
  terminalViewAttributes?: TerminalViewAttributes
  windowRestoresTerminals?: boolean
  agentHookEndpointNamespace?: string
  pluginShortcuts?: { overrides: Record<string, string[] | undefined>; floating?: boolean }
  orcaRootTrace?: OrcaRootTrace
  windowRestore?: BackendWindowRestore
  desktopLaunchId?: string
  heldBrowserServers?: { environmentId: string; viewHost?: string }[]
  browserHostClientId?: string
  restartElevatedTerminals?: boolean
  sshHolds?: unknown
  backendRestarted?: boolean
  /** When the first runtime reached ready this launch, in milliseconds since the epoch. */
  coreReadyAt?: number
  preferredSystemLanguages?: string[]
  wslHostsGate?: {
    state: 'open' | 'serve-only' | 'closed'
    policy: 'allow' | 'block' | 'missing' | null
    movedProjects: 'keep' | 'bring-back'
    autoMove?: { atLaunch: number; confirmed: boolean; liveCap: number | null }
    bridgeOffline?: boolean
  }
  desktopOwner?: BackendDesktopOwner
}

const BACKEND_USAGE_CAPABILITIES = [
  'usage',
  'usage.catalog',
  'usage.claudeProfileDirs',
  'usage.openCodeAccountDataDirs',
  'usage.telemetry'
] as const
export const BACKEND_CAPABILITIES = [...BACKEND_USAGE_CAPABILITIES, 'runtime'] as const

export function backendBootstrapRequirements(role: BackendSupervisorRole): {
  services: BackendService[]
  requiredCapabilities: string[]
} {
  return role === 'runtime'
    ? { services: ['usage', 'runtime'], requiredCapabilities: [...BACKEND_CAPABILITIES] }
    : { services: ['usage'], requiredCapabilities: [...BACKEND_USAGE_CAPABILITIES] }
}

/** Isolated per-channel concurrency budgets for the runtime control port so streams never starve unary calls or secrets. */
export const BACKEND_RUNTIME_RPC_LIMITS: BackendChannelLimits = {
  channels: {
    'runtime-browser': 128,
    'runtime-browser-stream': 16,
    // A viewer can hold a document watch and a pick at once.
    'runtime-browser-grab': 32,
    'runtime-browser-viewer': 128,
    [BACKEND_BROWSER_ROWS]: 1,
    'runtime-browser-answer': 16,
    'runtime-call': 256,
    'runtime-subscribe': 256,
    'runtime-stream': 256,
    'runtime-cleanup': 64,
    [BACKEND_MAIN_WINDOW_LOADED]: 1,
    'runtime-terminal': 256,
    'runtime-ipc': 256,
    'runtime-control': 256,
    // One grant and one revocation must fit even while ordinary control traffic is saturated.
    [BACKEND_PROFILE_OWNER]: 2,
    secrets: 64
  },
  maxWaiting: 4_096,
  neverWait: [
    'runtime-subscribe',
    'runtime-browser-stream',
    'runtime-browser-grab',
    'runtime-browser-viewer'
  ]
}

export const BACKEND_DOCUMENT_RPC_LIMITS: BackendChannelLimits = {
  ...BACKEND_RUNTIME_RPC_LIMITS,
  neverWait: [
    ...(BACKEND_RUNTIME_RPC_LIMITS.neverWait ?? []),
    DEFAULT_CHANNEL_BUCKET,
    'runtimeEnvironments'
  ],
  // A burst of input must leave room to open a replacement preview.
  resolveChannel: (method) =>
    method === 'terminalPreview:input' ? method : defaultBackendRpcChannel(method),
  channels: {
    ...BACKEND_RUNTIME_RPC_LIMITS.channels,
    runtimeEnvironments: 256,
    pty: 64,
    terminalPreview: 32,
    'terminalPreview:input': 32
  },
  requestsPerSecond: { pty: 1024, terminalPreview: 512, 'terminalPreview:input': 512 }
}

/** Exact Claude transcript anchors observed for the automation's own completed chat turn. */
export type AutomationClaudeChatTurn = {
  sessionId: string
  promptUuid: string
  replyUuid: string
  startedAt: number
  completedAt: number
}

export type AutomationUsageInput = {
  worktreeId: string | null
  terminalSessionId: string | null
  /** The chat's provider-native session id (Claude's session id, Codex's thread id), when the run has a structured chat. */
  providerSessionId?: string | null
  startedAt: number | null
  completedAt: number | null
  /** Null asks for exact turn evidence when the reused chat's turn couldn't be proved. */
  claudeChatTurn?: AutomationClaudeChatTurn | null
  /** Only a scan started at or after this holds the run's last responses; `completedAt` when absent. */
  scanStartedAfter?: number | null
}
export type AutomationUsageClient = {
  getAutomationRunUsage(input: AutomationUsageInput): Promise<AutomationRunUsage>
}

export function backendRoleMessages(role: BackendSupervisorRole) {
  const n = role === 'runtime' ? 'Orca backend' : 'Usage'
  const a = role === 'runtime' ? 'restarting it' : 'refreshing the usage view'
  return {
    disconnected: `${n} disconnected. Try again after it reconnects.`,
    startFailed: `${n} could not start. Try ${a}.`,
    unavailableTimeout: `${n} is still unavailable. Try ${a}.`
  }
}
