import { z } from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import type { RuntimeRpcResponse } from '../remote-runtime/rpc/runtime-rpc-envelope'
import type { AutomationRunUsage } from '../automations/history/automation-run'
import {
  BACKEND_CAPABILITIES,
  BackendServiceNameSchema
} from './backend-service-registry'

export { BACKEND_CAPABILITIES }

export const BACKEND_PORT_REQUEST = 'backend:connect'
export const BACKEND_PORT_DELIVERY = 'backend:port'
export const BACKEND_CONNECTION_CHANGED = 'backend:connectionChanged'
export const BACKEND_UTILITY_PROCESS_NAME = 'Orca backend'

export type BackendConnectionPurpose = 'demand' | 'recovery'
/** Main reports the renderer page a port serves; the document never names itself. */
export const BackendDocumentRoleSchema = lazyZodSchema(() => z.enum(['main', 'space', 'popout']))
export type BackendDocumentRole = z.infer<typeof BackendDocumentRoleSchema>
/** Main's private admission of one document port, bound to the backend incarnation it was minted for. */
export const BackendDocumentAdmissionSchema = lazyZodSchema(() =>
  z
    .object({
      type: z.literal('client'),
      incarnation: z.string().min(1).max(128),
      document: z.object({ id: z.string().uuid(), role: BackendDocumentRoleSchema }).strip()
    })
    .strip()
)
export type BackendDocumentAdmission = z.infer<typeof BackendDocumentAdmissionSchema>
export type BackendDocumentBinding = z.infer<typeof BackendDocumentAdmissionSchema>['document'] & {
  incarnation: string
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

export const BackendBootstrapSchema = lazyZodSchema(() =>
  z
    .object({
      protocol: z.literal(1),
      requiredCapabilities: z.array(z.string().max(128)).max(32),
      services: z.array(BackendServiceNameSchema).min(1),
      build: z.string().max(256),
      paths: z.object({
        userData: z.string().min(1)
      }),
      appPath: z.string().min(1),
      isPackaged: z.boolean(),
      // Linux only: lets the backend stop once main is gone.
      desktopOwner: z
        .object({
          pid: z.number().int().positive(),
          startTicks: z.string().regex(/^\d{1,20}$/),
          pidNamespace: z.string().min(1).max(64)
        })
        .optional()
    })
    .strip()
)
export type BackendBootstrap = z.infer<typeof BackendBootstrapSchema>
export type BackendDesktopOwner = NonNullable<BackendBootstrap['desktopOwner']>

export const BackendEventFrameSchema = lazyZodSchema(() =>
  z
    .object({
      event: z.string().min(1).max(128),
      channel: z.string().min(1).max(128),
      seq: z.number().int().nonnegative(),
      data: z.unknown()
    })
    .strip()
)
export type BackendEventFrame = z.infer<typeof BackendEventFrameSchema>

export const BackendServiceSubscribeParamsSchema = lazyZodSchema(() =>
  z
    .object({
      event: z.string().min(1).max(128),
      params: z.unknown().optional()
    })
    .strip()
)

export const BackendServiceUnsubscribeParamsSchema = lazyZodSchema(() =>
  z
    .object({
      event: z.string().min(1).max(128)
    })
    .strip()
)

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
  /** The chat's provider-native session id (Claude's session id), when the run has a structured chat. */
  providerSessionId?: string | null
  startedAt: number | null
  completedAt: number | null
}
export type AutomationUsageClient = {
  getAutomationRunUsage(input: AutomationUsageInput): Promise<AutomationRunUsage>
}
