import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { PLUGIN_CHAT_APP_LIMIT } from '../contributions/plugin-chat-app-contribution'
import { PLUGIN_COMMAND_LIMIT } from '../contributions/plugin-command-contribution'
import { PLUGIN_EVENT_NAMES } from '../contributions/plugin-event-contribution'
import { pluginCommandIdSchema, pluginIdSchema } from '../manifest/plugin-manifest-fields'
import { PLUGIN_CAPABILITY_KINDS } from '../capabilities/plugin-capabilities'
import { pluginEvent, type PluginEvent } from '../frames/plugin-protocol'
import {
  PLUGIN_TASK_SOURCE_LIMIT,
  PLUGIN_TASK_SOURCE_OPERATIONS
} from '../tasks/plugin-task-source'
import { pluginWorkerPanelPostSchema } from './plugin-panel-bridge-protocol'
import { sliceAtCodeUnitLimit } from '../../text/surrogate-safe-text-slice'

/**
 * The worker fork channel, on the shared envelope (plugin-protocol.ts). Validate both sides:
 * third-party worker code cannot supply trusted structure. Host calls are the worker's `req`s;
 * the methods and events below are the host's lifecycle traffic.
 */

export const PLUGIN_HOST_STRUCTURED_IPC_ENV = 'ORCA_PLUGIN_HOST_STRUCTURED_IPC'

export const WORKER_EVENTS = {
  /** host → worker, {@link PluginWorkerInit}. */
  init: 'init',
  /** worker → host, `{ commands, taskSources }` registered on activate. */
  ready: 'ready',
  log: 'log',
  fatal: 'fatal',
  shutdown: 'shutdown',
  /** worker → host, {@link PluginWorkerPanelPost}: `orca.panels.post`. */
  panelPost: 'panel.post',
  /** host → worker, {@link PluginDataChanged}: a panel or the person changed storage or settings. */
  dataChanged: 'data.changed'
} as const

/** host → worker requests; the worker answers each with a `res`. */
export const WORKER_METHODS = {
  invokeCommand: 'command.invoke',
  invokeTaskSource: 'taskSource.invoke',
  deliverEvent: 'event.deliver',
  /** A panel's `plugin.request`, answered by the handler from `orca.panels.handle`. */
  panelRequest: 'panel.request',
  /** One hook, answered with a decision (plugin-worker-hooks.ts). */
  runHook: 'hook.run'
} as const

export const pluginWorkerInitSchema = lazyZodSchema(() =>
  z.object({
    /** Qualified `<publisher>.<id>` key. */
    pluginId: z.string().min(1),
    pluginRoot: z.string().min(1),
    mainEntry: z.string().min(1),
    /** Worker-side early refusals only; host rechecks every call regardless of declared grants. */
    grantedCapabilities: z.array(z.enum(PLUGIN_CAPABILITY_KINDS)),
    /** A development plugin: `host.has` also answers for proposed methods. */
    allowProposed: z.boolean().optional(),
    /** The plugin keeps a chat app connected: it gets `orca.chat`. */
    holdsConnection: z.boolean().optional(),
    /** How long `deactivate` may take; absent means {@link PLUGIN_WORKER_SHUTDOWN_GRACE_MS}. */
    shutdownGraceMs: z.number().int().positive().optional()
  })
)

export const pluginWorkerInvokeParamsSchema = lazyZodSchema(() =>
  z.object({
    commandId: z.string().min(1),
    args: z.unknown().optional()
  })
)

/** Params are validated host-side before they are sent. */
export const pluginWorkerInvokeTaskSourceParamsSchema = lazyZodSchema(() =>
  z.object({
    sourceId: pluginIdSchema,
    operation: z.enum(PLUGIN_TASK_SOURCE_OPERATIONS),
    params: z.unknown().optional()
  })
)

export const pluginWorkerDeliverParamsSchema = lazyZodSchema(() =>
  z.object({
    event: z.enum(PLUGIN_EVENT_NAMES),
    payload: z.unknown()
  })
)

export const pluginWorkerReadySchema = lazyZodSchema(() =>
  z.object({
    /** Command ids the worker registered handlers for (⊆ manifest commands). */
    commands: z.array(pluginCommandIdSchema).max(PLUGIN_COMMAND_LIMIT),
    /** Task source ids the worker registered (⊆ manifest taskSources). */
    taskSources: z.array(pluginIdSchema).max(PLUGIN_TASK_SOURCE_LIMIT).default([]),
    /** Ids passed to `orca.chat.register`; only from a worker that has `orca.chat`. */
    chatApps: z.array(pluginIdSchema).max(PLUGIN_CHAT_APP_LIMIT).optional(),
    /** Those of them that have a `signIn`. */
    chatSignIns: z.array(pluginIdSchema).max(PLUGIN_CHAT_APP_LIMIT).optional()
  })
)

export const pluginWorkerLogSchema = lazyZodSchema(() =>
  z.object({
    level: z.enum(['info', 'warn', 'error']),
    message: z.string().max(8192)
  })
)

export const pluginWorkerFatalSchema = lazyZodSchema(() =>
  z.object({
    error: z.string().max(8192),
    /** The file itself is at fault, so another try gives the same. */
    cannotLoad: z.literal(true).optional()
  })
)

export type PluginWorkerReady = z.infer<typeof pluginWorkerReadySchema>
export type PluginWorkerInit = z.infer<typeof pluginWorkerInitSchema>

const pluginWorkerChildEventSchema = lazyZodSchema(() =>
  z.discriminatedUnion('event', [
    z.object({ event: z.literal(WORKER_EVENTS.ready), payload: pluginWorkerReadySchema }),
    z.object({ event: z.literal(WORKER_EVENTS.log), payload: pluginWorkerLogSchema }),
    z.object({ event: z.literal(WORKER_EVENTS.fatal), payload: pluginWorkerFatalSchema }),
    z.object({ event: z.literal(WORKER_EVENTS.panelPost), payload: pluginWorkerPanelPostSchema })
  ])
)

/** A worker → host lifecycle event, or null for anything else. */
export function readPluginWorkerEvent(
  message: PluginEvent
): z.infer<typeof pluginWorkerChildEventSchema> | null {
  const parsed = pluginWorkerChildEventSchema.safeParse(message)
  return parsed.success ? parsed.data : null
}

export function pluginWorkerLog(level: 'info' | 'warn' | 'error', message: string): PluginEvent {
  return pluginEvent(WORKER_EVENTS.log, { level, message: sliceAtCodeUnitLimit(message, 8192) })
}

export function pluginWorkerFatal(error: string, cannotLoad = false): PluginEvent {
  return pluginEvent(WORKER_EVENTS.fatal, {
    error: sliceAtCodeUnitLimit(error, 8192),
    ...(cannotLoad ? { cannotLoad } : {})
  })
}

export const PLUGIN_WORKER_READY_TIMEOUT_MS = 10_000
export const PLUGIN_WORKER_INVOKE_TIMEOUT_MS = 30_000
/** Bounds deactivate on shutdown: the parent SIGKILLs after it, and an orphaned worker exits after it. */
export const PLUGIN_WORKER_SHUTDOWN_GRACE_MS = 2_000
/** The same bound for a worker that holds a chat app connection. */
export const PLUGIN_CONNECTION_SHUTDOWN_GRACE_MS = 5_000
/** Dispose idle workers and refork on their next trigger. */
export const PLUGIN_WORKER_IDLE_REAP_MS = 5 * 60_000
/** How often the main process sweeps for idle workers. */
export const PLUGIN_WORKER_REAP_INTERVAL_MS = 60_000
/** Default cap on concurrently-active workers; excess activations queue. */
export const PLUGIN_WORKER_MAX_ACTIVE_DEFAULT = 5
/** Soft cap on always-running hook workers, which hold no slot of the cap above. */
export const PLUGIN_WORKER_MAX_KEEP_WARM_DEFAULT = 16
