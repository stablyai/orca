// Wraps production RPC method declarations by name for the slow paired Home Chat test fixture.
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
  onWorkerDockGate: (gate: WorkerDockGate) => void
}

function collectProductionMethods(): RpcAnyMethodDeclaration[] {
  const all: RpcAnyMethodDeclaration[] = [
    ...EAGER_RPC_METHODS,
    ...PAIRING_METHODS,
    ...HOST_CAPABILITY_METHODS,
    ...RUNTIME_CLIENT_CAPABILITY_METHODS,
    ...SIDEBAR_REPO_ICON_METHODS,
    ...BOT_RPC_METHODS,
    ...REPO_METHODS,
    ...WORKTREE_METHODS,
    ...SESSION_TAB_METHODS,
    SESSION_TAB_OPEN_FILE_METHOD,
    ...CLIENT_UI_METHODS,
    ...WINDOW_OWNERSHIP_METHODS,
    ...NOTIFICATION_METHODS,
    ...NATIVE_CHAT_METHODS,
    ...STRUCTURED_AGENT_SESSION_AGENTS_METHODS,
    ...STRUCTURED_AGENT_SESSION_METHODS,
    ...STRUCTURED_AGENT_SESSION_ATTACHMENT_METHODS,
    ...ORCHESTRATION_METHODS,
    ...AGENT_ACTIVITY_METHODS,
    ...PLUGIN_LIST_METHODS,
    ...AUTOMATION_METHODS,
    ...AUTOMATIC_WORK_METHODS
  ]
  const seen = new Set<string>()
  const unique: RpcAnyMethodDeclaration[] = []
  for (const method of all) {
    if (!seen.has(method.name)) {
      seen.add(method.name)
      unique.push(method)
    }
  }
  return unique
}

function asRecord(value: unknown): Record<string, unknown> {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return Object.fromEntries(Object.entries(value))
  }
  return {}
}

function readStringField(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key]
  return typeof value === 'string' ? value : undefined
}

function readCursorSequence(record: Record<string, unknown>): number | undefined {
  const cursor = asRecord(record.cursor)
  return typeof cursor.sequence === 'number' ? cursor.sequence : undefined
}

export function buildSlowChatRpcMethods(hooks: SlowChatMethodHooks): RpcAnyMethodDeclaration[] {
  const {
    atlasBotId,
    atlasSessionId,
    atlasParty,
    notebookBotId,
    notebookSessionId,
    journal,
    getPolicy,
    record
  } = hooks
  const seededSessions = new Set([atlasSessionId, notebookSessionId])
  let historyId = 0
  let subscribeId = 0
  let workerDockAttempts = 0
  let dockRevision = 0

  const cursorOf = (sequence: number) => ({ epoch: journal.epoch, sequence })
  const backgroundTasksFor = (withWorkerDock: boolean) => ({
    state: 'monitoring' as const,
    ...(withWorkerDock ? { workerDock: { revision: 'archive:1', open: true } } : {}),
    tasks: []
  })

  const buildHistoryReply = (
    sessionId: string,
    direction: string,
    part: number,
    withWorkerDock: boolean
  ) => {
    const items = journal.rowsBySegment(sessionId, part)
    const firstSeq = Number(items[0]!.sequence)
    const lastSeq = Number(items.at(-1)!.sequence)
    const oldest = cursorOf(firstSeq)
    const newest = cursorOf(lastSeq)
    const isBefore = direction === 'before'
    const tip = sessionId === atlasSessionId ? journal.tip : lastSeq
    return {
      ok: true as const,
      page: {
        sessionId,
        epoch: journal.epoch,
        fence: 1,
        direction,
        items,
        latestTurn: sessionId === atlasSessionId ? journal.latestTurn : undefined,
        backgroundTasks: backgroundTasksFor(withWorkerDock),
        removedItemIds: [],
        submissions: [],
        window: { oldest, newest, nextCursor: isBefore ? oldest : newest },
        liveCursor: cursorOf(tip),
        hasOlder: sessionId === atlasSessionId && part < 3,
        hasNewer: isBefore
      }
    }
  }

  return eraseRpcMethods(collectProductionMethods()).map((method) => {
    if (method.name === 'bots.chat.open' && !('stream' in method)) {
      return {
        ...method,
        handler: async (params: unknown, ctx: RpcContext) => {
          const botId = readStringField(asRecord(params), 'botId')
          if (botId === atlasBotId) {
            return { sessionId: atlasSessionId }
          }
          if (botId === notebookBotId) {
            return { sessionId: notebookSessionId }
          }
          return method.handler(params, ctx)
        }
      }
    }
    if (method.name === 'agentSession.unsubscribe' && !('stream' in method)) {
      return {
        ...method,
        handler: async (params: unknown, ctx: RpcContext) => {
          const sessionId = readStringField(asRecord(params), 'sessionId')
          if (sessionId && seededSessions.has(sessionId)) {
            return { unsubscribed: true }
          }
          return method.handler(params, ctx)
        }
      }
    }
    if (method.name === 'agentSession.history' && !('stream' in method)) {
      return {
        ...method,
        handler: async (params: unknown, ctx: RpcContext) => {
          const raw = asRecord(params)
          const sessionId = readStringField(raw, 'sessionId') ?? ''
          const direction = readStringField(raw, 'direction') ?? 'tail'
          const cursorSeq = readCursorSequence(raw)
          if (!seededSessions.has(sessionId)) {
            return method.handler(params, ctx)
          }
          const isBefore = direction === 'before'
          let part = 0
          if (isBefore && sessionId === atlasSessionId) {
            const idx = [0, 1, 2].findIndex(
              (seg) => Number(journal.rowsBySegment(atlasSessionId, seg)[0]?.sequence) === cursorSeq
            )
            if (idx === -1) {
              throw new Error(`Unknown before cursor sequence: ${String(cursorSeq)}`)
            }
            part = idx + 1
          }
          const callId = ++historyId
          record('history.request', {
            id: callId,
            sessionId,
            direction,
            part,
            anchor: cursorSeq ?? null
          })
          const policy = getPolicy()
          const shouldGate =
            sessionId === atlasSessionId &&
            policy.gated &&
            (isBefore || policy.gateTailHistory === true)
          if (shouldGate) {
            await new Promise<void>((resolve, reject) => {
              hooks.onHistoryGate({
                id: callId,
                sessionId,
                direction,
                segment: part,
                anchorSequence: cursorSeq ?? null,
                receivedAt: Date.now(),
                release: () => resolve(),
                reject: (err) => reject(err)
              })
            })
          }
          record('history.reply', { sessionId, direction, part })
          return buildHistoryReply(
            sessionId,
            direction,
            part,
            sessionId === atlasSessionId && getPolicy().includeWorkerDockOnCurrent
          )
        }
      }
    }
    if (method.name === 'agentSession.subscribe' && 'stream' in method && method.stream) {
      return {
        ...method,
        handler: async (params: unknown, ctx, emit) => {
          const raw = asRecord(params)
          const sessionId = readStringField(raw, 'sessionId') ?? ''
          const cursorSeq = readCursorSequence(raw)
          const p = {
            sessionId,
            cursor: cursorSeq !== undefined ? { sequence: cursorSeq } : undefined
          }
          if (!seededSessions.has(p.sessionId)) {
            return method.handler(params, ctx, emit)
          }
          let closed = false
          ctx.signal?.addEventListener('abort', () => {
            closed = true
          })
          const id = ++subscribeId
          record('subscribe.open', {
            id,
            sessionId: p.sessionId,
            cursorSequence: p.cursor?.sequence ?? null
          })
          const emitBatch = (
            items: readonly Record<string, unknown>[],
            withWorkerDock: boolean
          ) => {
            if (closed) {
              return
            }
            const lastSeq =
              items.length > 0
                ? Number(items.at(-1)!.sequence)
                : p.sessionId === atlasSessionId
                  ? journal.tip
                  : 1
            emit({
              type: 'batch',
              sessionId: p.sessionId,
              fence: 1,
              latestTurn: p.sessionId === atlasSessionId ? journal.latestTurn : undefined,
              backgroundTasks: backgroundTasksFor(withWorkerDock),
              batch: {
                cursor: cursorOf(lastSeq),
                items,
                removedItemIds: [],
                submissions: []
              }
            })
          }
          if (p.sessionId === notebookSessionId || !getPolicy().gated) {
            emitBatch([], p.sessionId === atlasSessionId && getPolicy().includeWorkerDockOnCurrent)
            record('subscribe.current', { sessionId: p.sessionId, fast: true })
            await new Promise<void>((resolve) => {
              if (closed) {
                resolve()
                return
              }
              ctx.signal?.addEventListener('abort', () => resolve(), { once: true })
            })
            return
          }
          await new Promise<void>((resolve) => {
            const finish = (): void => {
              if (closed) {
                return
              }
              closed = true
              try {
                emit({ type: 'end' })
              } catch {
                // Transport already closed.
              }
              resolve()
            }
            ctx.signal?.addEventListener(
              'abort',
              () => {
                closed = true
                resolve()
              },
              { once: true }
            )
            hooks.onSubscribeGate({
              id,
              sessionId: p.sessionId,
              cursorSequence: p.cursor?.sequence ?? null,
              receivedAt: Date.now(),
              emitCurrent: (opts) => {
                const withDock = opts?.withWorkerDock ?? getPolicy().includeWorkerDockOnCurrent
                record('subscribe.current', { sessionId: p.sessionId, withDock })
                emitBatch([], withDock)
              },
              emitDelta: (customItems) => {
                const items = customItems ?? journal.rowsBySegment(atlasSessionId, -1)
                record('subscribe.delta', { sessionId: p.sessionId, count: items.length })
                emitBatch(items, getPolicy().includeWorkerDockOnCurrent)
              },
              disconnect: () => {
                record('subscribe.disconnect', { sessionId: p.sessionId, id })
                finish()
              },
              isClosed: () => closed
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
          record('workerDock.subscribe', { attempt, includeRows: params.includeRows !== false })
          let closed = false
          await new Promise<void>((resolve) => {
            const finish = (): void => {
              if (closed) {
                return
              }
              closed = true
              try {
                emit({ type: 'end' })
              } catch {
                // Transport already closed.
              }
              resolve()
            }
            ctx.signal?.addEventListener(
              'abort',
              () => {
                closed = true
                resolve()
              },
              { once: true }
            )
            if (!getPolicy().gated) {
              emit(
                buildRunningWorkersSnapshot(
                  params.party,
                  3,
                  params.includeRows !== false,
                  ++dockRevision
                )
              )
              record('workerDock.emitted', { attempt, workers: 3, fast: true })
              return
            }
            hooks.onWorkerDockGate({
              attempt,
              party: params.party,
              includeRows: params.includeRows !== false,
              receivedAt: Date.now(),
              emitRunningWorkers: (count = 3) => {
                if (closed) {
                  return
                }
                emit(
                  buildRunningWorkersSnapshot(
                    params.party,
                    count,
                    params.includeRows !== false,
                    ++dockRevision
                  )
                )
                record('workerDock.emitted', { attempt, workers: count })
              },
              close: finish
            })
          })
        }
      })
    }
    return method
  })
}
