import { z } from 'zod'
import type { ExecutionHostId } from '../execution-host/execution-host'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { isTerminalInputKind } from '../terminal/input/terminal-input-kind'
import {
  decodeWindowOwnershipPayload,
  parseExactHostId,
  parseWindowClaim
} from '../window-ownership/window-claim-codec'
import type {
  WindowClaim,
  WindowOwnershipPayload,
  WindowOwnershipSnapshot,
  WorkspaceIdentity
} from '../window-ownership/window-claims'
import type {
  HeldPtyInputSegment,
  OwnershipMoveFailedNotice,
  OwnershipMovedNotice,
  OwnershipReleaseRequest,
  OwnershipReleaseResponse,
  WindowBoundsRect,
  WindowDropPoint
} from '../window-ownership/window-ownership-contracts'
import { isPlainRecord } from '../validation/plain-record'

export { BACKEND_WINDOW_HOST_CORE_CHANNEL } from './backend-control-lane-channels'

export type SerializableOwnershipReleaseResponse = OwnershipReleaseResponse
type OpenReq = {
  readonly kind: 'project' | 'bot' | 'workspace' | 'tab'
  readonly windowKey: string
  readonly primaryClaim: WindowClaim
  readonly claims?: readonly WindowClaim[]
  readonly dropPoint?: WindowDropPoint
  readonly bounds?: WindowBoundsRect | null
}

const s = () => z.string().min(1)
const u = () => z.number().int().nonnegative()
const nn = () => z.number().nonnegative()
const str = (v: unknown): v is string => typeof v === 'string' && v.length > 0
const strs = (v: unknown): boolean => Array.isArray(v) && v.every(str)
const snap = (v: unknown): v is WindowOwnershipSnapshot =>
  isPlainRecord(v) && Array.isArray(v.claims) && isPlainRecord(v.ownerByWorkspace)
const rect = (v: unknown): v is WindowBoundsRect =>
  isPlainRecord(v) && [v.x, v.y, v.width, v.height].every(Number.isFinite)
const isOpen = (v: unknown): v is OpenReq =>
  isPlainRecord(v) &&
  ['project', 'bot', 'workspace', 'tab'].includes(String(v.kind)) &&
  str(v.windowKey) &&
  parseWindowClaim(v.primaryClaim) !== null
const isRel = (v: unknown): v is OwnershipReleaseRequest =>
  isPlainRecord(v) && str(v.transferId) && strs(v.workspaces)
const isMoved = (v: unknown): v is OwnershipMovedNotice =>
  isPlainRecord(v) && str(v.fromWindowKey) && str(v.toWindowKey) && strs(v.workspaces)
const isFail = (v: unknown): v is OwnershipMoveFailedNotice =>
  isPlainRecord(v) &&
  typeof v.targetWindowKey === 'string' &&
  typeof v.reason === 'string' &&
  strs(v.workspaces)
const isPay = (v: unknown): v is WindowOwnershipPayload => decodeWindowOwnershipPayload(v) !== null
const isSegs = (v: unknown): v is HeldPtyInputSegment[] =>
  Array.isArray(v) &&
  v.every((x) => isPlainRecord(x) && str(x.data) && isTerminalInputKind(x.inputKind))
const cz = <T>(fn: (v: unknown) => v is T) => z.custom<T>(fn)

const rowZ = () =>
  z.object({
    windowKey: s(),
    kind: z.enum(['main', 'project', 'bot', 'workspace', 'tab']),
    rendererId: u(),
    windowId: u(),
    crashed: z.boolean(),
    focused: z.boolean(),
    focusRank: u().optional(),
    firstLoad: z.boolean().optional(),
    visible: z.boolean().optional(),
    minimized: z.boolean().optional(),
    loading: z.boolean()
  })
const relRespZ = () =>
  z.object({
    transferId: s(),
    heldInput: z.record(z.string(), cz(isSegs)),
    flushIncomplete: z.boolean().optional()
  })
const persistedRecordZ = () =>
  z.object({
    windowKey: z.string(),
    kind: z.enum(['main', 'project', 'bot', 'workspace', 'tab']),
    parentWindowKey: z.string().optional(),
    payload: z.unknown().optional()
  })
export const BackendWindowRestoreSchema = lazyZodSchema(() =>
  z.object({ records: z.array(persistedRecordZ()), owners: z.record(z.string(), s()) })
)
export type BackendWindowRestore = z.infer<typeof BackendWindowRestoreSchema>

const restoredRecordZ = () =>
  z.object({
    windowKey: s(),
    kind: z.enum(['project', 'bot', 'workspace', 'tab']),
    payload: cz(isPay),
    title: z.string().nullable()
  })
const labelsZ = () =>
  z.object({
    mainWindow: s(),
    floatingTerminal: s(),
    locale: s().optional(),
    andMoreForms: z.record(s(), s()).optional()
  })
const workspaceRefZ = () =>
  z.object({
    hostId: z.custom<ExecutionHostId>((v): v is ExecutionHostId => parseExactHostId(v) !== null),
    workspaceKey: s()
  })

const statusBarVisibleZ = () =>
  z.object({
    whenMainVisible: z.boolean(),
    whenMainHidden: z.boolean()
  })

export const BackendWindowVisibilityStateSchema = lazyZodSchema(() =>
  z.object({
    live: z.boolean(),
    visible: z.boolean(),
    focused: z.boolean(),
    battery: z.boolean(),
    reconnected: z.boolean().optional(),
    labels: labelsZ().optional(),
    statusBarVisible: statusBarVisibleZ().optional(),
    windows: z.array(rowZ()).default([])
  })
)
export type BackendWindowVisibilityState = z.infer<typeof BackendWindowVisibilityStateSchema>
export type BackendWindowTableRow = BackendWindowVisibilityState['windows'][number]
export type BackendWindowLabels = NonNullable<BackendWindowVisibilityState['labels']>
export type BackendStatusBarVisibilitySnapshot = NonNullable<
  BackendWindowVisibilityState['statusBarVisible']
>
export const BackendWindowOpenResultSchema = lazyZodSchema(() =>
  z.object({ ok: z.boolean(), row: rowZ().optional() })
)
export const BackendWindowReleaseResultSchema = lazyZodSchema(() =>
  z.object({ response: relRespZ(), rendererId: u() }).nullable()
)
export const BackendWindowMoveWorkspaceResultSchema = lazyZodSchema(() =>
  z.object({ remoteFolder: workspaceRefZ().optional() }).nullable()
)
export const WindowOwnershipSnapshotSchema = lazyZodSchema(() => cz(snap))
export const BackendWindowRestoreResultSchema = lazyZodSchema(() =>
  z.object({ restorable: z.array(restoredRecordZ()) })
)
export type BackendWindowRestoreResult = z.infer<typeof BackendWindowRestoreResultSchema>

export const BackendWindowHostActionSchema = lazyZodSchema(() =>
  z.discriminatedUnion('type', [
    z.object({ type: z.literal('open'), request: cz(isOpen), title: z.string().nullable() }),
    z.object({ type: z.literal('openMain'), inBackground: z.boolean().optional() }),
    z.object({
      type: z.literal('focus'),
      windowKey: s(),
      mode: z.enum(['focus', 'show-inactive'])
    }),
    z.object({
      type: z.literal('selectWorkspace'),
      windowKey: s(),
      ref: workspaceRefZ(),
      providesInitialSurface: z.boolean().optional(),
      tabId: s().optional(),
      leafId: s().optional()
    }),
    z.object({ type: z.literal('destroy'), windowKey: s() }),
    z.object({ type: z.literal('close'), windowKey: s() }),
    z.object({ type: z.literal('release'), windowKey: s(), request: cz(isRel), timeoutMs: nn() }),
    z.object({
      type: z.literal('heldInputSettled'),
      rendererId: u(),
      ackId: s(),
      accepted: z.boolean()
    }),
    z.object({ type: z.literal('releaseAborted'), windowKey: s(), transferId: s() }),
    z.object({ type: z.literal('moved'), windowKey: s(), notice: cz(isMoved) }),
    z.object({ type: z.literal('moveFailed'), windowKey: s(), notice: cz(isFail) }),
    z.object({ type: z.literal('changed'), snapshot: cz(snap) }),
    z.object({
      type: z.literal('transfers'),
      workspaces: z.array(z.custom<WorkspaceIdentity>(str)).readonly()
    }),
    z.object({
      type: z.literal('titles'),
      titles: z.record(z.string(), z.string()),
      needsYou: z.array(z.object({ key: s(), ws: z.custom<WorkspaceIdentity>(str) }))
    }),
    z.object({
      type: z.literal('payload'),
      windowKey: s(),
      payload: cz(isPay).optional(),
      parentWindowKey: s().nullable().optional(),
      kind: z.enum(['project', 'bot', 'workspace', 'tab']).optional()
    })
  ])
)
export type BackendWindowHostAction = z.infer<typeof BackendWindowHostActionSchema>

/** Encode a window payload update across the control channel, using null to clear an explicit undefined parent. */
export function buildWindowPayloadAction(
  windowKey: string,
  payload: WindowOwnershipPayload,
  opts?: {
    readonly parentWindowKey?: string
    readonly kind?: 'project' | 'bot' | 'workspace' | 'tab'
  }
): Extract<BackendWindowHostAction, { type: 'payload' }> {
  return {
    type: 'payload',
    windowKey,
    payload,
    ...(opts && Object.hasOwn(opts, 'parentWindowKey')
      ? { parentWindowKey: opts.parentWindowKey ?? null }
      : {}),
    ...(opts?.kind ? { kind: opts.kind } : {})
  }
}

export const BackendWindowHostCoreCallSchema = lazyZodSchema(() =>
  z.discriminatedUnion('call', [
    z.object({
      call: z.literal('closing'),
      args: z.object({ windowKey: s(), bounds: cz(rect).nullable() })
    }),
    z.object({ call: z.literal('snapshot') }),
    z.object({
      call: z.literal('otherWindowTabs'),
      args: z.object({ askingWindowKey: s(), alsoIn: z.array(workspaceRefZ()).optional() })
    }),
    z.object({ call: z.literal('settled') }),
    z.object({ call: z.literal('waitReady'), args: z.object({ windowKey: s(), timeoutMs: nn() }) }),
    z.object({
      call: z.literal('lateHeldInput'),
      args: z.object({
        ptyId: s(),
        segments: cz(isSegs),
        allowedWorkspaces: z.array(z.custom<WorkspaceIdentity>(str)),
        rendererId: u()
      })
    }),
    z.object({
      call: z.literal('restore'),
      args: z.object({ records: z.array(persistedRecordZ()) })
    }),
    z.object({
      call: z.literal('finishRestore'),
      args: z.object({ registeredWindowKeys: z.array(s()) })
    }),
    z.object({
      call: z.literal('quitFreeze'),
      args: z.object({ frozen: z.boolean() })
    }),
    z.object({
      call: z.literal('rendererGone'),
      args: z.object({ windowKey: s(), rendererId: u().nullable() })
    }),
    z.object({ call: z.literal('release'), args: z.object({ windowKey: s() }) }),
    z.object({
      call: z.literal('moveWorkspace'),
      args: z.object({ windowKey: s(), kind: s() })
    })
  ])
)
export type BackendWindowHostCoreCall = z.infer<typeof BackendWindowHostCoreCallSchema>
