import { z } from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

/** Desktop runtime status, window-graph sync, and browser-driver IPC invoke channels owned by backend. */
export const BACKEND_WINDOW_GRAPH_IPC_INVOKE_CHANNELS = [
  'runtime:getStatus',
  'runtime:syncWindowGraph',
  'runtime:syncAgentStatus',
  'runtime:getClientHostedBrowserRows',
  'runtime:getBrowserRemoteViewerPages',
  'runtime:getBrowserDrivers',
  'runtime:reclaimBrowserForDesktop'
] as const

export type BackendWindowGraphIpcInvokeChannel =
  (typeof BACKEND_WINDOW_GRAPH_IPC_INVOKE_CHANNELS)[number]

/** Main-only one-way notify channel carrying window-graph attach, reload, crash, and close events. */
export const BACKEND_WINDOW_GRAPH_LIFECYCLE_NOTIFY_CHANNEL = 'window:graphLifecycle' as const

export const BACKEND_WINDOW_GRAPH_IPC_NOTIFY_CHANNELS = [
  BACKEND_WINDOW_GRAPH_LIFECYCLE_NOTIFY_CHANNEL
] as const

const positiveInt = () => z.number().int().positive()

export const BackendWindowGraphLifecycleEventSchema = lazyZodSchema(() =>
  z.discriminatedUnion('op', [
    z.object({
      op: z.literal('windowAttached'),
      windowId: positiveInt(),
      isMain: z.boolean()
    }),
    z.object({
      op: z.literal('reloadStarted'),
      windowId: positiveInt(),
      isMain: z.boolean(),
      reloadToken: positiveInt()
    }),
    z.object({
      op: z.literal('reloadCancelled'),
      windowId: positiveInt(),
      isMain: z.boolean(),
      reloadToken: positiveInt()
    }),
    z.object({
      op: z.literal('loadFinished'),
      windowId: positiveInt(),
      isMain: z.boolean()
    }),
    z.object({
      op: z.literal('rendererFailed'),
      windowId: positiveInt(),
      isMain: z.boolean(),
      reason: z.enum(['renderer-frame-unavailable', 'renderer-process-gone'])
    }),
    z.object({
      op: z.literal('windowClosed'),
      windowId: positiveInt(),
      isMain: z.boolean()
    })
  ])
)
export type BackendWindowGraphLifecycleEvent = z.infer<
  typeof BackendWindowGraphLifecycleEventSchema
>
