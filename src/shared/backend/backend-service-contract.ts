import { validateTerminalViewAttributes } from '../terminal/protocol/queries/terminal-view-attributes'
import { BackendWindowRestoreSchema } from './backend-window-host-contract'
import { z } from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { USAGE_PROVIDER_KEYS } from './backend-service-constants'
export {
  BACKEND_CAPABILITIES,
  BACKEND_CONNECTION_CHANGED,
  BACKEND_PORT_DELIVERY,
  BACKEND_PORT_REQUEST,
  BACKEND_PUBLIC_USAGE_METHOD,
  BACKEND_STALL_REPORT,
  BACKEND_UTILITY_PROCESS_NAME,
  backendBootstrapRequirements,
  type AutomationUsageClient,
  type AutomationUsageInput,
  type BackendBootstrap,
  type BackendConnectionListener,
  type BackendConnectionPurpose,
  type BackendConnectionState,
  type BackendDesktopOwner,
  type BackendDocumentAdmission,
  type BackendDocumentBinding,
  type BackendDocumentRetirement,
  type BackendDocumentRole,
  type BackendDocumentWindowKind,
  type BackendPortDelivery,
  type BackendStartupProgressMessage,
  type BackendSupervisorRole,
  type UsageCall,
  type UsageProviderKey
} from './backend-service-constants'

/** Main reports the renderer page a port serves; the document never names itself. */
const BackendDocumentRoleSchema = lazyZodSchema(() => z.enum(['main', 'space', 'popout']))
const BackendDocumentWindowKindSchema = lazyZodSchema(() =>
  z.enum(['main', 'project', 'bot', 'workspace', 'tab', 'dashboard', 'space'])
)
/** Main's private admission of one document port, bound to the backend incarnation it was minted for. */
export const BackendDocumentAdmissionSchema = lazyZodSchema(() =>
  z
    .object({
      type: z.literal('client'),
      incarnation: z.string().min(1).max(128),
      document: z
        .object({
          id: z.string().uuid(),
          documentId: z.string().min(1).max(256).optional(),
          role: BackendDocumentRoleSchema,
          kind: BackendDocumentWindowKindSchema,
          windowId: z.number().int().positive(),
          webContentsId: z.number().int().positive(),
          windowKey: z.string().min(1),
          trust: z.enum(['full', 'companion'])
        })
        .strip()
    })
    .strip()
)

export const UsageProviderSchema = lazyZodSchema(() => z.enum(USAGE_PROVIDER_KEYS))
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
/** A renderer-privileged usage call (`<provider>:<action>`); the usage service rejects anything else. */
export const UsageCallParams = lazyZodSchema(() =>
  z.object({
    method: z.string().min(1).max(128),
    params: z.unknown().optional()
  })
)

const BackendServiceSchema = lazyZodSchema(() => z.enum(['usage', 'runtime']))

export const BackendPluginShortcutsSchema = lazyZodSchema(() =>
  z.object({
    overrides: z.record(z.string(), z.array(z.string()).optional()),
    floating: z.boolean()
  })
)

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
      systemPrefersDark: z.boolean().optional(),
      terminalViewAttributes: z
        .unknown()
        .transform((value) => validateTerminalViewAttributes(value) ?? undefined)
        .optional(),
      windowRestoresTerminals: z.boolean().optional(),
      desktopPid: z.number().int().positive().optional(),
      agentHookEndpointNamespace: z.string().min(1).max(256).optional(),
      orcaRootTrace: z.enum(['absent', 'present', 'unknown']).optional(),
      // Shared by all runtime children of one desktop process.
      pluginShortcuts: BackendPluginShortcutsSchema.partial({ floating: true }).optional(),
      sshHolds: z.unknown().optional(),
      windowRestore: BackendWindowRestoreSchema.optional(),
      desktopLaunchId: z.string().uuid().optional(),
      heldBrowserServers: z
        .array(z.object({ environmentId: z.string(), viewHost: z.string().optional() }))
        .optional(),
      browserHostClientId: z.string().min(1).max(256).optional(),
      backendRestarted: z.boolean().optional(),
      coreReadyAt: z.number().int().optional(),
      restartElevatedTerminals: z.boolean().optional(),
      preferredSystemLanguages: z.array(z.string().max(64)).max(32).optional(),
      // Runtime role: main's resolved WSL hosts gate, so the backend core never re-reads the disk.
      wslHostsGate: z
        .object({
          state: z.enum(['open', 'serve-only', 'closed']),
          policy: z.enum(['allow', 'block', 'missing']).nullable(),
          movedProjects: z.enum(['keep', 'bring-back']),
          autoMove: z
            .object({
              atLaunch: z.number().min(0).max(100),
              confirmed: z.boolean(),
              liveCap: z.number().min(0).max(100).nullable()
            })
            .optional(),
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

export const BackendRequestSchema = lazyZodSchema(() =>
  z
    .object({
      id: z.string().min(1).max(128),
      method: z.string().min(1).max(128),
      params: z.unknown().optional()
    })
    .strip()
)
