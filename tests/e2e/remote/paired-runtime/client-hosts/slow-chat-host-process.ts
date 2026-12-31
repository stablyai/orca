// Child tsx entrypoint hosting the real paired OrcaRuntimeRpcServer with wrapped production RPCs.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setAppEnvironment, type AppEnvironment } from '#shared/app-lifecycle/app-environment'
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

function sendIpc(message: Record<string, unknown>): void {
  if (typeof process.send === 'function') {
    process.send(message)
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return Object.fromEntries(Object.entries(value))
  }
  return {}
}

async function main(): Promise<void> {
  const baseDir = process.env.ORCA_SLOW_CHAT_BASE_DIR || os.tmpdir()
  mkdirSync(baseDir, { recursive: true })
  const userDataPath = mkdtempSync(path.join(baseDir, 'orca-slow-chat-host-'))
  const homeDir = path.join(userDataPath, 'home')
  mkdirSync(homeDir, { recursive: true })

  const testEnv: AppEnvironment = {
    getPath: (name) => {
      switch (name) {
        case 'userData':
          return userDataPath
        case 'home':
          return homeDir
        case 'temp':
          return path.join(userDataPath, 'tmp')
        case 'logs':
          return path.join(userDataPath, 'logs')
        case 'appData':
          return path.join(userDataPath, 'appdata')
        case 'downloads':
          return path.join(userDataPath, 'downloads')
        case 'exe':
          return process.execPath
      }
    },
    getAppPath: () => process.cwd(),
    getVersion: () => '1.4.214',
    isPackaged: () => false,
    onWillQuit: () => undefined,
    exit: () => undefined,
    getAppMetrics: () => []
  }
  setAppEnvironment(testEnv)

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
  // Install the real StructuredAgentSessionHost + AgentSessionAttachmentStore (no stubs).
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
  const atlasParty = formatOrcaSessionAddress(atlasSessionId)

  let policy: SlowChatPolicy = {
    gated: false,
    includeWorkerDockOnCurrent: false,
    gateTailHistory: false
  }
  const historyGates = new Map<number, HistoryGate>()
  const subscribeGates = new Map<number, SubscribeGate>()
  const workerDockGates = new Map<number, WorkerDockGate>()

  const wrappedMethods = buildSlowChatRpcMethods({
    atlasBotId: atlasBot.id,
    atlasSessionId,
    atlasParty,
    notebookBotId: notebookBot.id,
    notebookSessionId,
    journal,
    getPolicy: () => policy,
    record: (event, detail) => {
      sendIpc({ type: 'host.event', at: Date.now(), event, ...(detail ? { detail } : {}) })
    },
    onHistoryGate: (gate) => {
      historyGates.set(gate.id, gate)
      sendIpc({
        type: 'history.gate',
        id: gate.id,
        sessionId: gate.sessionId,
        direction: gate.direction,
        segment: gate.segment,
        anchorSequence: gate.anchorSequence,
        receivedAt: gate.receivedAt
      })
    },
    onSubscribeGate: (gate) => {
      subscribeGates.set(gate.id, gate)
      sendIpc({
        type: 'subscribe.gate',
        id: gate.id,
        sessionId: gate.sessionId,
        cursorSequence: gate.cursorSequence,
        receivedAt: gate.receivedAt
      })
    },
    onWorkerDockGate: (gate) => {
      workerDockGates.set(gate.attempt, gate)
      sendIpc({
        type: 'workerDock.gate',
        attempt: gate.attempt,
        party: gate.party,
        includeRows: gate.includeRows,
        receivedAt: gate.receivedAt
      })
    }
  })

  const server = new OrcaRuntimeRpcServer({
    runtime,
    userDataPath,
    enableWebSocket: true,
    wsPort: 0,
    methods: wrappedMethods
  })
  await server.start()

  const wsEndpoint = server.getWebSocketEndpoint()
  if (!wsEndpoint) {
    await server.stop()
    throw new Error('Slow chat host WebSocket listener did not start')
  }
  const serverPort = Number(new URL(wsEndpoint).port)
  const offer = server.createPairingOffer({
    address: '127.0.0.1',
    scope: 'runtime',
    name: 'SlowChatLab'
  })
  if (!offer.available) {
    await server.stop()
    throw new Error('Slow chat host could not mint a pairing offer')
  }

  let pillItemCreated = false
  const botActor = {
    kind: 'bot' as const,
    botId: atlasBot.id,
    chatId: atlasSessionId
  }

  const releaseAll = (): void => {
    for (const gate of historyGates.values()) {
      gate.release()
    }
    historyGates.clear()
    for (const gate of subscribeGates.values()) {
      if (!gate.isClosed()) {
        gate.disconnect()
      }
    }
    subscribeGates.clear()
    for (const gate of workerDockGates.values()) {
      gate.close()
    }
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

  process.on('message', (raw: unknown) => {
    const msg = asRecord(raw)
    const type = typeof msg.type === 'string' ? msg.type : ''
    if (type === 'setPolicy') {
      const patch = asRecord(msg.patch)
      policy = {
        gated: typeof patch.gated === 'boolean' ? patch.gated : policy.gated,
        includeWorkerDockOnCurrent:
          typeof patch.includeWorkerDockOnCurrent === 'boolean'
            ? patch.includeWorkerDockOnCurrent
            : policy.includeWorkerDockOnCurrent,
        gateTailHistory:
          typeof patch.gateTailHistory === 'boolean'
            ? patch.gateTailHistory
            : policy.gateTailHistory
      }
    } else if (type === 'setWaitingNeedsYouPill') {
      const active = msg.active === true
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
    } else if (type === 'history.release' && typeof msg.id === 'number') {
      historyGates.get(msg.id)?.release()
      historyGates.delete(msg.id)
    } else if (type === 'history.reject' && typeof msg.id === 'number') {
      historyGates
        .get(msg.id)
        ?.reject(new Error(typeof msg.message === 'string' ? msg.message : 'rejected'))
      historyGates.delete(msg.id)
    } else if (type === 'subscribe.emitCurrent' && typeof msg.id === 'number') {
      const withWorkerDock =
        typeof msg.withWorkerDock === 'boolean' ? msg.withWorkerDock : undefined
      subscribeGates
        .get(msg.id)
        ?.emitCurrent(withWorkerDock === undefined ? undefined : { withWorkerDock })
    } else if (type === 'subscribe.emitDelta' && typeof msg.id === 'number') {
      subscribeGates.get(msg.id)?.emitDelta()
    } else if (type === 'subscribe.disconnect' && typeof msg.id === 'number') {
      subscribeGates.get(msg.id)?.disconnect()
      subscribeGates.delete(msg.id)
    } else if (type === 'workerDock.emitRunningWorkers' && typeof msg.attempt === 'number') {
      const count = typeof msg.count === 'number' ? msg.count : 3
      workerDockGates.get(msg.attempt)?.emitRunningWorkers(count)
    } else if (type === 'workerDock.close' && typeof msg.attempt === 'number') {
      workerDockGates.get(msg.attempt)?.close()
      workerDockGates.delete(msg.attempt)
    } else if (type === 'releaseAllPending') {
      releaseAll()
    } else if (type === 'dispose') {
      void dispose().finally(() => {
        sendIpc({ type: 'disposed' })
        process.exit(0)
      })
    }
  })

  process.on('SIGTERM', () => {
    void dispose().finally(() => process.exit(0))
  })

  sendIpc({
    type: 'ready',
    serverPort,
    pairingUrl: offer.pairingUrl,
    atlasBotId: atlasBot.id,
    atlasSessionId,
    notebookBotId: notebookBot.id,
    notebookSessionId,
    epoch: journal.epoch,
    tipSequence: journal.tip
  })
}

void main().catch((error: unknown) => {
  sendIpc({
    type: 'startup_error',
    message: error instanceof Error ? (error.stack ?? error.message) : String(error)
  })
  process.exit(1)
})
