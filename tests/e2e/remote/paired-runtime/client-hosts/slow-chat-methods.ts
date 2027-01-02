import { HistoryParams } from '#shared/rpc-contract/structured-agent-session/structured-agent-session-params'
import { bindStructuredAgentSessionStream } from '../../../../../src/main/runtime/rpc/methods/structured-sessions/subscriptions/structured-agent-session-status-stream'
import { structuredAgentSessionSubscriptionId } from '../../../../../src/main/runtime/rpc/methods/structured-sessions/subscriptions/structured-agent-session-subscription-id'
import type { RpcAnyMethodDeclaration, RpcContext } from '../../../../../src/main/runtime/rpc/core'
import { eraseRpcMethods } from '../../../../../src/main/runtime/rpc/core'
import { EAGER_RPC_METHODS } from '../../../../../src/main/runtime/rpc/methods/eager-rpc-method-registry'
import { PAIRING_METHODS } from '../../../../../src/main/runtime/rpc/methods/pairing/pairing'
import { HOST_CAPABILITY_METHODS } from '../../../../../src/main/runtime/rpc/methods/host-management/host-capabilities'
import { RUNTIME_CLIENT_CAPABILITY_METHODS } from '../../../../../src/main/runtime/rpc/methods/client-events/runtime-client-capabilities'
import { SIDEBAR_REPO_ICON_METHODS } from '../../../../../src/main/runtime/rpc/methods/sidebar-inputs/sidebar-repo-icons'
import { BOT_RPC_METHODS } from '../../../../../src/main/runtime/rpc/methods/bot-rpc-methods'
import { REPO_METHODS } from '../../../../../src/main/runtime/rpc/methods/projects/repo'
import { WORKTREE_METHODS } from '../../../../../src/main/runtime/rpc/methods/workspaces/worktree'
import { SESSION_TAB_METHODS } from '../../../../../src/main/runtime/rpc/methods/session-tabs/session-tabs'
import { SESSION_TAB_OPEN_FILE_METHOD } from '../../../../../src/main/runtime/rpc/methods/session-tabs/session-tab-open-file-method'
import { CLIENT_UI_METHODS } from '../../../../../src/main/runtime/rpc/methods/client-state/client-ui'
import { WINDOW_OWNERSHIP_METHODS } from '../../../../../src/main/runtime/rpc/methods/window-ownership/window-ownership'
import { NOTIFICATION_METHODS } from '../../../../../src/main/runtime/rpc/methods/notifications/notifications'
import { NATIVE_CHAT_METHODS } from '../../../../../src/main/runtime/rpc/methods/native-chat/native-chat'
import { STRUCTURED_AGENT_SESSION_AGENTS_METHODS } from '../../../../../src/main/runtime/rpc/methods/structured-sessions/catalog/structured-agent-session-agents'
import { STRUCTURED_AGENT_SESSION_METHODS } from '../../../../../src/main/runtime/rpc/methods/structured-sessions/structured-agent-session'
import { STRUCTURED_AGENT_SESSION_ATTACHMENT_METHODS } from '../../../../../src/main/runtime/rpc/methods/structured-sessions/attachments/structured-agent-session-attachments'
import { ORCHESTRATION_METHODS } from '../../../../../src/main/runtime/rpc/methods/orchestration/orchestration'
import { defineOrchestrationStreamingMethod } from '../../../../../src/main/runtime/rpc/methods/orchestration/access/orchestration-method-access'
import { AGENT_ACTIVITY_METHODS } from '../../../../../src/main/runtime/rpc/methods/workspaces/agent-activity-methods'
import { PLUGIN_LIST_METHODS } from '../../../../../src/main/runtime/rpc/methods/plugins/plugin-list-rpc'
import { AUTOMATION_METHODS } from '../../../../../src/main/runtime/rpc/methods/automations/automations'
import { AUTOMATIC_WORK_METHODS } from '../../../../../src/main/runtime/rpc/methods/automations/automatic-work'
import { WorkerDockSubscribe } from '#shared/orchestration/dock/worker-dock'
import {
  buildRunningWorkersSnapshot,
  type HistoryGate,
  type SeededJournal,
  type SlowChatPolicy,
  type SubscribeGate,
  type WorkerDockGate
} from './slow-chat-journal-seed'

export type SlowChatMethodHooks = {
  atlasBotId: string
  atlasSessionId: string
  atlasParty: string
  notebookBotId: string
  notebookSessionId: string
  journal: SeededJournal
  getPolicy: () => SlowChatPolicy
  record: (event: string, detail?: Record<string, unknown>) => void
  onHistoryGate: (gate: HistoryGate) => void
  onSubscribeGate: (gate: SubscribeGate) => void
  onSubscribeClosed: (id: number) => void
  onWorkerDockGate: (gate: WorkerDockGate) => void
}

function collectProductionMethods(): RpcAnyMethodDeclaration[] {
  const seen = new Set<string>()
  const unique: RpcAnyMethodDeclaration[] = []
  for (const method of [
    EAGER_RPC_METHODS,
    PAIRING_METHODS,
    HOST_CAPABILITY_METHODS,
    RUNTIME_CLIENT_CAPABILITY_METHODS,
    SIDEBAR_REPO_ICON_METHODS,
    BOT_RPC_METHODS,
    REPO_METHODS,
    WORKTREE_METHODS,
    SESSION_TAB_METHODS,
    [SESSION_TAB_OPEN_FILE_METHOD],
    CLIENT_UI_METHODS,
    WINDOW_OWNERSHIP_METHODS,
    NOTIFICATION_METHODS,
    NATIVE_CHAT_METHODS,
    STRUCTURED_AGENT_SESSION_AGENTS_METHODS,
    STRUCTURED_AGENT_SESSION_METHODS,
    STRUCTURED_AGENT_SESSION_ATTACHMENT_METHODS,
    ORCHESTRATION_METHODS,
    AGENT_ACTIVITY_METHODS,
    PLUGIN_LIST_METHODS,
    AUTOMATION_METHODS,
    AUTOMATIC_WORK_METHODS
  ].flat()) {
    if (!seen.has(method.name)) {
      seen.add(method.name)
      unique.push(method)
    }
  }
  return unique
}

const asRecord = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v)) : {}
const readStr = (r: Record<string, unknown>, k: string): string | undefined =>
  typeof r[k] === 'string' ? r[k] : undefined
const readNum = (r: Record<string, unknown>, k: string): number | undefined =>
  typeof r[k] === 'number' ? r[k] : undefined

function holdStream(
  signal: AbortSignal | undefined,
  emitEnd: () => void,
  onReady: (ctl: { isClosed: () => boolean; finish: () => void }) => void
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    let closed = Boolean(signal?.aborted)
    const finish = (): void => {
      if (closed) {
        return
      }
      closed = true
      try {
        emitEnd()
        resolve()
      } catch (error) {
        reject(error)
      }
    }
    if (closed) {
      resolve()
      return
    }
    signal?.addEventListener('abort', () => ((closed = true), resolve()), { once: true })
    onReady({ isClosed: () => closed, finish })
  })
}

export function buildSlowChatRpcMethods(hooks: SlowChatMethodHooks): RpcAnyMethodDeclaration[] {
  const { atlasBotId, atlasSessionId, atlasParty, notebookBotId, notebookSessionId, journal } =
    hooks
  const { getPolicy, record } = hooks
  const seeded = new Set([atlasSessionId, notebookSessionId])
  let historyId = 0
  let subscribeId = 0
  let workerDockAttempts = 0
  let dockRevision = 0

  const cursorOf = (sequence: number) => ({ epoch: journal.epoch, sequence })
  const bgTasks = (withDock: boolean) => ({
    state: 'monitoring' as const,
    ...(withDock ? { workerDock: { revision: 'archive:1', open: true } } : {}),
    tasks: []
  })

  const buildHistoryReply = (
    { sessionId, direction, cursor, limit }: ReturnType<typeof HistoryParams.parse>,
    part: number
  ) => {
    const after = direction === 'after'
    const items = after
      ? journal.rowsAfter(sessionId, cursor?.sequence ?? 0, limit)
      : journal.rowsBySegment(sessionId, part)
    const oldest = items.length ? cursorOf(Number(items[0]!.sequence)) : null
    const newest = items.length ? cursorOf(Number(items.at(-1)!.sequence)) : null
    const tip = sessionId === atlasSessionId ? journal.tip : 1
    const isBefore = direction === 'before'
    return {
      ok: true as const,
      page: {
        sessionId,
        epoch: journal.epoch,
        direction,
        items,
        latestTurn: sessionId === atlasSessionId ? journal.latestTurn : undefined,
        removedItemIds: [],
        submissions: [],
        window: {
          oldest,
          newest,
          nextCursor: (isBefore ? oldest : newest) ?? cursor ?? cursorOf(tip)
        },
        liveCursor: cursorOf(tip),
        hasOlder: after ? Boolean(cursor?.sequence) : sessionId === atlasSessionId && part < 3,
        hasNewer: isBefore || (after && newest !== null && newest.sequence < tip)
      }
    }
  }

  return eraseRpcMethods(collectProductionMethods()).map((method) => {
    if (method.name === 'bots.chat.open' && !('stream' in method)) {
      return {
        ...method,
        handler: async (params: unknown, ctx: RpcContext) => {
          const botId = readStr(asRecord(params), 'botId')
          if (botId === atlasBotId || botId === notebookBotId) {
            const sessionId = botId === atlasBotId ? atlasSessionId : notebookSessionId
            record('bots.chat.open', { botId, sessionId })
            return { sessionId }
          }
          return method.handler(params, ctx)
        }
      }
    }
    if (method.name === 'agentSession.history' && !('stream' in method)) {
      return {
        ...method,
        handler: async (params: unknown, ctx: RpcContext) => {
          const request = HistoryParams.parse(params)
          const { sessionId, direction, cursor, limit } = request
          if (!seeded.has(sessionId)) {
            return method.handler(params, ctx)
          }
          const cursorSeq = cursor?.sequence
          const isBefore = direction === 'before'
          const policy = getPolicy()
          const useRealSizing = sessionId === atlasSessionId && policy.useRealHostSizing === true
          let part = 0
          if (isBefore && sessionId === atlasSessionId && !useRealSizing) {
            const idx = [0, 1, 2].findIndex(
              (seg) => Number(journal.rowsBySegment(atlasSessionId, seg)[0]?.sequence) === cursorSeq
            )
            if (idx === -1) {
              throw new Error(`Unknown before cursor sequence: ${String(cursorSeq)}`)
            }
            part = idx + 1
          }
          const id = ++historyId
          record('history.request', {
            id,
            sessionId,
            direction,
            part,
            anchor: cursorSeq ?? null,
            limit: limit ?? null,
            realSizing: useRealSizing
          })
          if (
            sessionId === atlasSessionId &&
            policy.gated &&
            (isBefore || policy.gateTailHistory === true)
          ) {
            await new Promise<void>((resolve) =>
              hooks.onHistoryGate({ id, sessionId, direction, segment: part, release: resolve })
            )
          }
          const withDock = sessionId === atlasSessionId && getPolicy().includeWorkerDockOnCurrent
          const result = useRealSizing
            ? journal.readHistory(request)
            : buildHistoryReply(request, part)
          const { items, hasOlder } = result.page
          record('history.reply', {
            sessionId,
            direction,
            part,
            count: items.length,
            hasOlder,
            realSizing: useRealSizing
          })
          return {
            ...result,
            page: {
              ...result.page,
              fence: 1,
              ...(useRealSizing ? { hostNow: Date.now() } : {}),
              backgroundTasks: bgTasks(withDock)
            }
          }
        }
      }
    }
    if (method.name === 'agentSession.subscribe' && 'stream' in method && method.stream) {
      return {
        ...method,
        handler: async (params: unknown, ctx, emit) => {
          const raw = asRecord(params)
          const sessionId = readStr(raw, 'sessionId') ?? ''
          if (!seeded.has(sessionId)) {
            return method.handler(params, ctx, emit)
          }
          const cursorSequence = readNum(asRecord(raw.cursor), 'sequence') ?? null
          const id = ++subscribeId
          record('subscribe.open', { id, sessionId, cursorSequence })
          await new Promise<void>((resolve) => {
            const stream = bindStructuredAgentSessionStream(
              ctx,
              structuredAgentSessionSubscriptionId(ctx, sessionId),
              () => {
                resolve()
                hooks.onSubscribeClosed(id)
                if (!ctx.signal?.aborted) {
                  emit({ type: 'end' })
                }
              }
            )
            if (stream.isClosed()) {
              return
            }
            let lastSeq = sessionId === atlasSessionId ? journal.tip : 1
            const emitBatch = (items: readonly Record<string, unknown>[], withDock: boolean) => {
              if (stream.isClosed()) {
                return
              }
              if (items.length) {
                lastSeq = Number(items.at(-1)!.sequence)
              }
              emit({
                type: 'batch',
                sessionId,
                fence: 1,
                latestTurn: sessionId === atlasSessionId ? journal.latestTurn : undefined,
                backgroundTasks: bgTasks(withDock),
                batch: { cursor: cursorOf(lastSeq), items, removedItemIds: [], submissions: [] }
              })
            }
            if (sessionId === notebookSessionId || !getPolicy().gated) {
              emitBatch([], sessionId === atlasSessionId && getPolicy().includeWorkerDockOnCurrent)
              record('subscribe.current', { sessionId, fast: true })
              return
            }
            hooks.onSubscribeGate({
              id,
              sessionId,
              emitCurrent: (opts) => {
                const withDock = opts?.withWorkerDock ?? getPolicy().includeWorkerDockOnCurrent
                record('subscribe.current', { sessionId, withDock })
                emitBatch([], withDock)
              },
              emitDelta: (customItems) => {
                const items = customItems ?? journal.rowsBySegment(atlasSessionId, -1)
                record('subscribe.delta', { sessionId, count: items.length })
                emitBatch(items, getPolicy().includeWorkerDockOnCurrent)
              },
              disconnect: () => {
                record('subscribe.disconnect', { sessionId, id })
                stream.close()
              },
              isClosed: stream.isClosed
            })
          })
        }
      }
    }
    if (
      method.name === 'orchestration.workerDockSubscribe' &&
      'stream' in method &&
      method.stream
    ) {
      return defineOrchestrationStreamingMethod({
        name: 'orchestration.workerDockSubscribe',
        permission: method.permission,
        share: method.share,
        callers: method.callers,
        params: WorkerDockSubscribe,
        access: { kind: 'localOnly', targets: { party: 'party' } },
        handler: async (params, ctx, emit) => {
          if (params.party.toLowerCase() !== atlasParty.toLowerCase()) {
            return method.handler(params, ctx, emit)
          }
          const attempt = ++workerDockAttempts
          const includeRows = params.includeRows !== false
          record('workerDock.subscribe', { attempt, includeRows })
          await holdStream(
            ctx.signal,
            () => emit({ type: 'end' }),
            (ctl) => {
              if (!getPolicy().gated) {
                emit(buildRunningWorkersSnapshot(params.party, 3, includeRows, ++dockRevision))
                record('workerDock.emitted', { attempt, workers: 3, fast: true })
                return
              }
              hooks.onWorkerDockGate({
                attempt,
                emitRunningWorkers: (count = 3) => {
                  if (!ctl.isClosed()) {
                    emit(
                      buildRunningWorkersSnapshot(params.party, count, includeRows, ++dockRevision)
                    )
                    record('workerDock.emitted', { attempt, workers: count })
                  }
                },
                close: ctl.finish
              })
            }
          )
        }
      })
    }
    return method
  })
}
