// Child Node entrypoint hosting the real paired OrcaRuntimeRpcServer with wrapped production RPCs.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setAppEnvironment } from '#shared/app-lifecycle/app-environment'
import {
  formatOrcaSessionAddress,
  isOrcaSessionId
} from '#shared/agent-session/identity/orca-session-address'
import { createProfileStateStore } from '../../../../../src/main/persistence/profile-state/startup/profile-state-store-factory'
import { OrcaRuntimeService } from '../../../../../src/main/runtime/orca-runtime'
import { loadBotSubsystems } from '../../../../../src/main/runtime/construction/bot-subsystems-slot'
import { loadOrchestrationDbClass } from '../../../../../src/main/runtime/orchestration/db/orchestration-db-class'
import { OrcaRuntimeRpcServer } from '../../../../../src/main/runtime/rpc/server/runtime-rpc'
import { runtimeBotChats } from '../../../../../src/main/bots/chats/bot-chat-session'
import { stopStructuredAgentSessionRuntime } from '../../../../../src/main/runtime/agent-session/installation/structured-agent-session-runtime'
import {
  seedSlowChatJournal,
  type HistoryGate,
  type SlowChatPolicy,
  type SubscribeGate,
  type WorkerDockGate
} from './slow-chat-journal-seed'
import { buildSlowChatRpcMethods } from './slow-chat-methods'

const sendIpc = (msg: Record<string, unknown>): void => {
  if (typeof process.send === 'function') {
    process.send(msg)
  }
}
const asRec = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v)) : {}

async function main(): Promise<void> {
  const baseDir = process.env.ORCA_SLOW_CHAT_BASE_DIR || os.tmpdir()
  mkdirSync(baseDir, { recursive: true })
  const userDataPath = mkdtempSync(path.join(baseDir, 'orca-slow-chat-host-'))
  const homeDir = path.join(userDataPath, 'home')
  mkdirSync(homeDir, { recursive: true })

  const envPaths: Record<string, string> = {
    userData: userDataPath,
    home: homeDir,
    temp: path.join(userDataPath, 'tmp'),
    logs: path.join(userDataPath, 'logs'),
    appData: path.join(userDataPath, 'appdata'),
    downloads: path.join(userDataPath, 'downloads'),
    exe: process.execPath
  }
  setAppEnvironment({
    getPath: (n) => envPaths[n] ?? userDataPath,
    getAppPath: () => process.cwd(),
    getVersion: () => '1.4.214',
    isPackaged: () => false,
    onWillQuit: () => undefined,
    exit: () => undefined,
    getAppMetrics: () => []
  })

  await Promise.all([loadBotSubsystems(), loadOrchestrationDbClass()])
  const dataFile = path.join(userDataPath, 'orca-data.json')
  writeFileSync(dataFile, '{}\n')
  const { store } = createProfileStateStore({
    userDataPath,
    dataFile,
    databaseFile: path.join(userDataPath, 'profile-state.sqlite'),
    profileId: 'slow-chat-lab'
  })
  const runtime = new OrcaRuntimeService(store)
  await runtime.parts.chatHost.ensureStructuredAgentSessionHost()

  const atlasBot = await runtime.parts.bots.records.create({ name: 'Atlas', agent: 'claude' })
  const notebookBot = await runtime.parts.bots.records.create({ name: 'Notebook', agent: 'claude' })
  store.saveBot({ ...atlasBot, firstRun: undefined })
  store.saveBot({ ...notebookBot, firstRun: undefined })

  const chats = runtimeBotChats(runtime)
  const atlasSessionId = await chats.withChat(atlasBot.id, 'owner', async (id) => id)
  const notebookSessionId = await chats.withChat(notebookBot.id, 'owner', async (id) => id)
  if (!isOrcaSessionId(atlasSessionId) || !isOrcaSessionId(notebookSessionId)) {
    throw new Error('Bot Home chat sessions did not produce valid OrcaSessionIds')
  }
  const journal = seedSlowChatJournal(
    path.join(userDataPath, 'journal.sqlite'),
    atlasSessionId,
    notebookSessionId
  )

  let policy: SlowChatPolicy = {
    gated: false,
    includeWorkerDockOnCurrent: false,
    gateTailHistory: false,
    useRealHostSizing: false
  }
  const historyGates = new Map<number, HistoryGate>()
  const subscribeGates = new Map<number, SubscribeGate>()
  const workerDockGates = new Map<number, WorkerDockGate>()

  const server = new OrcaRuntimeRpcServer({
    runtime,
    userDataPath,
    enableWebSocket: true,
    wsPort: 0,
    methods: buildSlowChatRpcMethods({
      atlasBotId: atlasBot.id,
      atlasSessionId,
      atlasParty: formatOrcaSessionAddress(atlasSessionId),
      notebookBotId: notebookBot.id,
      notebookSessionId,
      journal,
      getPolicy: () => policy,
      record: (event, detail) =>
        sendIpc({ type: 'host.event', at: Date.now(), event, ...(detail ? { detail } : {}) }),
      onHistoryGate: (g) => {
        historyGates.set(g.id, g)
        sendIpc({
          type: 'history.gate',
          id: g.id,
          sessionId: g.sessionId,
          direction: g.direction,
          segment: g.segment
        })
      },
      onSubscribeGate: (g) => {
        subscribeGates.set(g.id, g)
        sendIpc({ type: 'subscribe.gate', id: g.id, sessionId: g.sessionId })
      },
      onWorkerDockGate: (g) => {
        workerDockGates.set(g.attempt, g)
        sendIpc({ type: 'workerDock.gate', attempt: g.attempt })
      }
    })
  })
  await server.start()

  const wsEndpoint = server.getWebSocketEndpoint()
  const offer = server.createPairingOffer({
    address: '127.0.0.1',
    scope: 'runtime',
    name: 'SlowChatLab'
  })
  if (!wsEndpoint || !offer.available) {
    await server.stop()
    throw new Error('Slow chat host WebSocket or pairing offer unavailable')
  }

  let pillItemCreated = false
  const botActor = { kind: 'bot' as const, botId: atlasBot.id, chatId: atlasSessionId }
  const releaseAll = (): void => {
    historyGates.forEach((g) => g.release())
    historyGates.clear()
    subscribeGates.forEach((g) => !g.isClosed() && g.disconnect())
    subscribeGates.clear()
    workerDockGates.forEach((g) => g.close())
    workerDockGates.clear()
  }

  let disposed = false
  const dispose = async (): Promise<void> => {
    if (disposed) {
      return
    }
    disposed = true
    releaseAll()
    await server.stop().catch(() => undefined)
    await stopStructuredAgentSessionRuntime().catch(() => undefined)
    await store.flushFinalOrThrowAsync().catch(() => undefined)
    journal.db.close()
    rmSync(userDataPath, { recursive: true, force: true })
  }

  const bool = (v: unknown, fb: boolean): boolean => (typeof v === 'boolean' ? v : fb)
  const handlers: Record<string, (m: Record<string, unknown>) => void> = {
    setPolicy: (m) => {
      const p = asRec(m.patch)
      policy = {
        gated: bool(p.gated, policy.gated),
        includeWorkerDockOnCurrent: bool(
          p.includeWorkerDockOnCurrent,
          policy.includeWorkerDockOnCurrent
        ),
        gateTailHistory: bool(p.gateTailHistory, policy.gateTailHistory ?? false),
        useRealHostSizing: bool(p.useRealHostSizing, policy.useRealHostSizing ?? false)
      }
    },
    setWaitingNeedsYouPill: (m) => {
      const active = m.active === true
      const items = runtime.parts.bots.botItems.store()
      if (!pillItemCreated && active) {
        items.add(
          {
            uid: 'archive-waiting-pill',
            ownerBotId: atlasBot.id,
            chatId: atlasSessionId,
            source: { kind: 'home', title: 'Atlas' },
            title: 'Waiting pill check',
            status: 'working',
            links: []
          },
          botActor
        )
        pillItemCreated = true
      }
      if (pillItemCreated) {
        items.set(
          'archive-waiting-pill',
          active
            ? { status: 'needs_you', comment: 'Confirm archive index?' }
            : { status: 'working' },
          botActor
        )
      }
      runtime.parts.bots.notifyBotsChanged({ kinds: ['items'], botIds: [atlasBot.id] })
    },
    'history.release': (m) => {
      if (typeof m.id === 'number') {
        historyGates.get(m.id)?.release()
        historyGates.delete(m.id)
      }
    },
    'subscribe.emitCurrent': (m) => {
      if (typeof m.id === 'number') {
        subscribeGates
          .get(m.id)
          ?.emitCurrent(
            typeof m.withWorkerDock === 'boolean' ? { withWorkerDock: m.withWorkerDock } : undefined
          )
      }
    },
    'subscribe.emitDelta': (m) => {
      if (typeof m.id === 'number') {
        subscribeGates.get(m.id)?.emitDelta()
      }
    },
    'subscribe.disconnect': (m) => {
      if (typeof m.id === 'number') {
        subscribeGates.get(m.id)?.disconnect()
        subscribeGates.delete(m.id)
      }
    },
    'workerDock.emitRunningWorkers': (m) => {
      if (typeof m.attempt === 'number') {
        workerDockGates
          .get(m.attempt)
          ?.emitRunningWorkers(typeof m.count === 'number' ? m.count : 3)
      }
    },
    'workerDock.close': (m) => {
      if (typeof m.attempt === 'number') {
        workerDockGates.get(m.attempt)?.close()
        workerDockGates.delete(m.attempt)
      }
    },
    releaseAllPending: releaseAll,
    dispose: () => void dispose().finally(() => (sendIpc({ type: 'disposed' }), process.exit(0)))
  }

  process.on('message', (raw: unknown) => {
    const msg = asRec(raw)
    if (typeof msg.type === 'string') {
      handlers[msg.type]?.(msg)
    }
  })
  process.on('SIGTERM', () => void dispose().finally(() => process.exit(0)))
  sendIpc({
    type: 'ready',
    serverPort: Number(new URL(wsEndpoint).port),
    pairingUrl: offer.pairingUrl,
    atlasSessionId,
    notebookSessionId
  })
}

void main().catch((error: unknown) => {
  sendIpc({
    type: 'startup_error',
    message: error instanceof Error ? (error.stack ?? error.message) : String(error)
  })
  process.exit(1)
})
