import { z } from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import type { RuntimeRpcResponse } from '../remote-runtime/rpc/runtime-rpc-envelope'
import type { AutomationRunUsage } from '../automations/history/automation-run'

export const BACKEND_PORT_REQUEST = 'backend:connect'
export const BACKEND_PORT_DELIVERY = 'backend:port'
export const BACKEND_CONNECTION_CHANGED = 'backend:connectionChanged'
export const BACKEND_STALL_REPORT = 'backend:stallReport'
export const BACKEND_UTILITY_PROCESS_NAME = 'Orca backend'

export type BackendConnectionPurpose = 'demand' | 'recovery'
export type BackendSupervisorRole = 'usage' | 'runtime'
export type BackendConnectionPhase =
  | 'stopped'
  | 'starting'
  | 'ready'
  | 'reconnecting'
  | 'unavailable'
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
/** Main reports the renderer page a port serves; the document never names itself. */
export const BackendDocumentRoleSchema = lazyZodSchema(() => z.enum(['main', 'space', 'popout']))
export type BackendDocumentRole = z.infer<typeof BackendDocumentRoleSchema>
/** Main's private admission of one document port, bound to the backend incarnation it was minted for. */
export const BackendDocumentAdmissionSchema = lazyZodSchema(() =>
  z
    .object({
      type: z.literal('client'),
      incarnation: z.string().min(1).max(128),
      document: z
        .object({
          id: z.string().uuid(),
          role: BackendDocumentRoleSchema,
          webContentsId: z.number().int().positive(),
          windowKey: z.string().min(1),
          trust: z.enum(['full', 'companion'])
        })
        .strip()
    })
    .strip()
)
export type BackendDocumentAdmission = z.infer<typeof BackendDocumentAdmissionSchema>
export type BackendDocumentBinding = z.infer<typeof BackendDocumentAdmissionSchema>['document'] & {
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
export type BackendConnectionDetail = { initial?: boolean; unavailable?: boolean }
export type BackendConnectionListener = (
  connected: boolean,
  detail?: BackendConnectionDetail
) => void

export const UsageProviderSchema = lazyZodSchema(() =>
  z.enum(['claudeUsage', 'codexUsage', 'openCodeUsage', 'museUsage'])
)
export type UsageProviderKey = z.infer<typeof UsageProviderSchema>
export const UsageActionSchema = lazyZodSchema(() =>
  z.enum([
    'getScanState',
    'setEnabled',
    'refresh',
    'getSnapshot',
    'getSummary',
    'getDaily',
    'getBreakdown',
    'getRecentSessions'
  ])
)
export type UsageAction = z.infer<typeof UsageActionSchema>
/** A renderer-privileged usage call (`<provider>:<action>`); the usage service rejects anything else. */
export const UsageCallParams = lazyZodSchema(() =>
  z.object({
    method: z.string().min(1).max(128),
    params: z.unknown().optional()
  })
)
export type UsageCall = z.infer<typeof UsageCallParams>
export const BACKEND_PUBLIC_USAGE_METHOD = 'usage.public'
export type BackendResponse = RuntimeRpcResponse<unknown>

export const BackendServiceSchema = lazyZodSchema(() => z.enum(['usage', 'runtime']))
export type BackendService = z.infer<typeof BackendServiceSchema>

export const BackendBootstrapSchema = lazyZodSchema(() =>
  z
    .object({
      protocol: z.literal(1),
      requiredCapabilities: z.array(z.string().max(128)).max(32),
      services: z.array(BackendServiceSchema).min(1).max(8),
      build: z.string().max(256),
      paths: z.object({
        userData: z.string().min(1)
      }),
      appPath: z.string().min(1),
      isPackaged: z.boolean(),
      agentHookEndpointNamespace: z.string().min(1).max(256).optional(),
      // Shared by all runtime children of one desktop process.
      desktopLaunchId: z.string().uuid().optional(),
      // Runtime role: main's resolved WSL hosts gate, so the backend core never re-reads the disk.
      wslHostsGate: z
        .object({
          state: z.enum(['open', 'serve-only', 'closed']),
          policy: z.enum(['allow', 'block', 'missing']).nullable(),
          movedProjects: z.enum(['keep', 'bring-back']),
          bridgeOffline: z.boolean().optional()
        })
        .optional(),
      // Linux only: lets the backend stop once main is gone.
      desktopOwner: z
        .object({
          pid: z.number().int().positive(),
          startTicks: z.string().regex(/^\d{1,20}$/),
          pidNamespace: z.string().min(1).max(64),
          socketPath: z.string().min(1).max(256).optional()
        })
        .optional()
    })
    .strip()
)
export type BackendBootstrap = z.infer<typeof BackendBootstrapSchema>
export type BackendDesktopOwner = NonNullable<BackendBootstrap['desktopOwner']>
export const BACKEND_USAGE_CAPABILITIES = [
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

export const BackendRequestSchema = lazyZodSchema(() =>
  z
    .object({
      id: z.string().min(1).max(128),
      method: z.string().min(1).max(128),
      params: z.unknown().optional()
    })
    .strip()
)

export type AutomationUsageInput = {
  worktreeId: string | null
  terminalSessionId: string | null
  /** The chat's provider-native session id (Claude's session id, Codex's thread id), when the run has a structured chat. */
  providerSessionId?: string | null
  startedAt: number | null
  completedAt: number | null
}
export type AutomationUsageClient = {
  getAutomationRunUsage(input: AutomationUsageInput): Promise<AutomationRunUsage>
}
