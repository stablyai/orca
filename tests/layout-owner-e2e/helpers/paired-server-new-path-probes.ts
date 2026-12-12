// Probes for paired-server pure-client E2E lanes: capability constant, server layout.subscribe
// sequence checks, PublishedPane.terminalHandle reads, and desktop runtime:* write spies.
import { join } from 'node:path'
import type { ElectronApplication, Page } from '@stablyai/playwright-test'
import { DEFAULT_LOCAL_ORCA_PROFILE_ID } from '../../../src/shared/orca-profiles/orca-profiles'
import { pairedRuntimeConnectionFromOffer } from '../../../src/shared/remote-runtime/pairing/paired-runtime-connection'
import { decodePairingOffer } from '../../../src/shared/remote-runtime/pairing/pairing'
import '../../../src/shared/remote-runtime/requests/remote-runtime-request-socket'
import { subscribeRemoteRuntimeTransport } from '../../../src/shared/remote-runtime/requests/remote-runtime-subscription-transport'
import type {
  PublishedPane,
  PublishedTab,
  PublishedTerminal,
  PublishedWorkspaceLayout
} from '../../../src/shared/workspace-layout/published-layout/workspace-layout-published'
import { acquireProfileStateRuntimeAdmission } from '../../../src/main/persistence/profile-state/access/profile-state-access'
import { openProfileStateDatabaseReadOnly } from '../../../src/main/persistence/profile-state/database/profile-state-database'
import { PROFILE_STATE_DOCUMENT_PARTS_TABLE } from '../../../src/main/persistence/profile-state/database/profile-state-database-schema'
import { readPersistedProfileState } from './persisted-profile-state'

/** Capability advertised by servers implementing the pure-client layout contract (PR 1). */
export const LAYOUT_REMOTE_CLIENT_CAPABILITY = 'layout.remoteClient.v1' as const

export type PublishedPaneWithHandle = PublishedPane & { terminalHandle?: string }

export type PublishedWorkspaceLayoutWithHandles = Omit<PublishedWorkspaceLayout, 'tabs'> & {
  tabs: (Omit<PublishedTab, 'terminal'> & {
    terminal?: Omit<PublishedTerminal, 'panes'> & { panes: PublishedPaneWithHandle[] }
  })[]
}

export type RuntimePartitionWriteEvent = {
  readonly op: 'session:set' | 'session:patch' | 'session:patch-entries'
  readonly hostId: string
  readonly status: string
}

export type RendererLayoutSubscribeEvent = {
  readonly senderId: number
  readonly selector: string
  readonly method: string
}

export type RuntimePartitionWriteSpyResult = {
  readonly runtimeWrites: readonly RuntimePartitionWriteEvent[]
  readonly rendererLayoutSubscribes: readonly RendererLayoutSubscribeEvent[]
}

type RuntimePartitionWriteSpyHandle = {
  read: () => RuntimePartitionWriteSpyResult
  reset: () => void
  stop: () => RuntimePartitionWriteSpyResult
}

declare global {
  var __pairedRuntimePartitionWriteSpy: RuntimePartitionWriteSpyHandle | undefined
}

async function readRawLayoutSnapshot(
  pairingUrl: string,
  workspaces: string[]
): Promise<Record<string, unknown> | null> {
  let resolveRaw: (value: Record<string, unknown> | null) => void = () => {}
  const received = new Promise<Record<string, unknown> | null>((resolve) => {
    resolveRaw = resolve
  })
  const subscription = await subscribeRemoteRuntimeTransport<unknown>(
    pairedRuntimeConnectionFromOffer(decodePairingOffer(pairingUrl)),
    'layout.subscribe',
    { workspaces },
    30_000,
    {
      onResponse: (response) => {
        if (!response.ok) {
          resolveRaw(null)
          return
        }
        const raw = response.result
        if (raw && typeof raw === 'object' && 'type' in raw && raw.type === 'snapshot') {
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: raw JSON-RPC snapshot object checked above.
          resolveRaw(raw as Record<string, unknown>)
        }
      },
      onError: () => resolveRaw(null),
      onClose: () => resolveRaw(null)
    }
  )
  try {
    const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), 15_000))
    return await Promise.race([received, timeout])
  } finally {
    subscription.close()
  }
}

/** Opens a short-lived `layout.subscribe` snapshot on the server and returns its numeric sequence suffix. */
export async function readServerLayoutSubscriptionSeq(pairingUrl: string): Promise<number> {
  const snapshot = await readRawLayoutSnapshot(pairingUrl, [])
  const subscriptionId = typeof snapshot?.subscriptionId === 'string' ? snapshot.subscriptionId : ''
  const match = /-(\d+)$/.exec(subscriptionId)
  if (!match) {
    throw new Error(`Unexpected layout.subscribe subscriptionId: ${JSON.stringify(subscriptionId)}`)
  }
  return Number(match[1])
}

/** Reads the raw `layout.subscribe` snapshot for `worktreeId`, preserving additive fields like `terminalHandle`. */
export async function readServerLayoutWithHandles(
  pairingUrl: string,
  worktreeId: string
): Promise<PublishedWorkspaceLayoutWithHandles | null> {
  const snapshot = await readRawLayoutSnapshot(pairingUrl, [worktreeId])
  if (!snapshot || !Array.isArray(snapshot.workspaces)) {
    return null
  }
  const entry = snapshot.workspaces.find(
    (
      candidate: unknown
    ): candidate is { key: string; layout: PublishedWorkspaceLayoutWithHandles } =>
      Boolean(
        candidate &&
        typeof candidate === 'object' &&
        'key' in candidate &&
        candidate.key === worktreeId &&
        'layout' in candidate &&
        candidate.layout &&
        typeof candidate.layout === 'object'
      )
  )
  return entry?.layout ?? null
}

/** Wraps desktop main's session write and runtimeEnvironments:subscribe IPC handlers to observe writes to `runtime:<environmentId>`. */
export async function installRuntimePartitionWriteSpy(
  app: ElectronApplication,
  environmentId: string
): Promise<void> {
  await app.evaluate(({ ipcMain }, envId) => {
    globalThis.__pairedRuntimePartitionWriteSpy?.stop()
    const targetHostId = `runtime:${envId}`
    type InvokeHandler = (event: Electron.IpcMainInvokeEvent, ...args: unknown[]) => unknown
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Electron stores ipcMain.handle callbacks in _invokeHandlers.
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, InvokeHandler> })
      ._invokeHandlers

    const runtimeWrites: RuntimePartitionWriteEvent[] = []
    const rendererLayoutSubscribes: RendererLayoutSubscribeEvent[] = []
    const originals = new Map<string, InvokeHandler>()

    for (const op of ['session:set', 'session:patch', 'session:patch-entries'] as const) {
      const orig = handlers.get(op)
      if (!orig) {
        continue
      }
      originals.set(op, orig)
      ipcMain.removeHandler(op)
      ipcMain.handle(op, async (event, ...args: unknown[]) => {
        const hostId = typeof args[1] === 'string' ? args[1] : null
        const result = await orig(event, ...args)
        if (hostId === targetHostId) {
          const status =
            result &&
            typeof result === 'object' &&
            'status' in result &&
            typeof result.status === 'string'
              ? result.status
              : 'void'
          runtimeWrites.push({ op, hostId, status })
        }
        return result
      })
    }

    const origEnvSub = handlers.get('runtimeEnvironments:subscribe')
    if (origEnvSub) {
      originals.set('runtimeEnvironments:subscribe', origEnvSub)
      ipcMain.removeHandler('runtimeEnvironments:subscribe')
      ipcMain.handle('runtimeEnvironments:subscribe', (event, rawArgs: unknown) => {
        if (rawArgs && typeof rawArgs === 'object') {
          const selector =
            'selector' in rawArgs && typeof rawArgs.selector === 'string' ? rawArgs.selector : ''
          const method =
            'method' in rawArgs && typeof rawArgs.method === 'string' ? rawArgs.method : ''
          if (selector === envId && method === 'layout.subscribe') {
            rendererLayoutSubscribes.push({ senderId: event.sender.id, selector, method })
          }
        }
        return origEnvSub(event, rawArgs)
      })
    }

    const read = (): RuntimePartitionWriteSpyResult => ({
      runtimeWrites: [...runtimeWrites],
      rendererLayoutSubscribes: [...rendererLayoutSubscribes]
    })

    const stop = (): RuntimePartitionWriteSpyResult => {
      const snapshot = read()
      for (const [channel, orig] of originals.entries()) {
        ipcMain.removeHandler(channel)
        ipcMain.handle(channel, orig)
      }
      originals.clear()
      globalThis.__pairedRuntimePartitionWriteSpy = undefined
      return snapshot
    }

    globalThis.__pairedRuntimePartitionWriteSpy = {
      read,
      reset: () => {
        runtimeWrites.length = 0
        rendererLayoutSubscribes.length = 0
      },
      stop
    }
  }, environmentId)
}

export async function resetRuntimePartitionWriteSpy(app: ElectronApplication): Promise<void> {
  await app.evaluate(() => globalThis.__pairedRuntimePartitionWriteSpy?.reset())
}

export async function readRuntimePartitionWriteSpy(
  app: ElectronApplication
): Promise<RuntimePartitionWriteSpyResult> {
  return app.evaluate(() => {
    const spy = globalThis.__pairedRuntimePartitionWriteSpy
    if (!spy) {
      throw new Error('Runtime partition write spy is not installed')
    }
    return spy.read()
  })
}

export async function stopRuntimePartitionWriteSpy(
  app: ElectronApplication
): Promise<RuntimePartitionWriteSpyResult | null> {
  return app.evaluate(() => globalThis.__pairedRuntimePartitionWriteSpy?.stop() ?? null)
}

export type PersistedRuntimePartitionSnapshot = {
  readonly sessionJson: string | null
  readonly partHashes: readonly [string, string][]
}

/** Captures both the parsed `runtime:<environmentId>` session and its SQLite part content hashes. */
export function snapshotPersistedRuntimePartition(
  userDataDir: string,
  environmentId: string,
  profileId = DEFAULT_LOCAL_ORCA_PROFILE_ID
): PersistedRuntimePartitionSnapshot {
  const hostId = `runtime:${environmentId}`
  const state = readPersistedProfileState(userDataDir, profileId)
  const sessions =
    state.workspaceSessionsByHostId &&
    typeof state.workspaceSessionsByHostId === 'object' &&
    !Array.isArray(state.workspaceSessionsByHostId)
      ? // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: parsed profile-state root object checked above.
        (state.workspaceSessionsByHostId as Record<string, unknown>)
      : null
  const session = sessions && Object.hasOwn(sessions, hostId) ? sessions[hostId] : null
  const sessionJson = session === null || session === undefined ? null : JSON.stringify(session)

  const admission = acquireProfileStateRuntimeAdmission(userDataDir)
  try {
    const opened = openProfileStateDatabaseReadOnly(
      join(userDataDir, 'profiles', profileId, 'profile-state.db'),
      profileId
    )
    try {
      const hasPartsTable = opened.db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
        .get(PROFILE_STATE_DOCUMENT_PARTS_TABLE)
      const partHashes: [string, string][] = []
      if (hasPartsTable) {
        const rows = opened.db
          .prepare(
            `SELECT part_key, content_hash FROM ${PROFILE_STATE_DOCUMENT_PARTS_TABLE}
             WHERE part_key LIKE ? ORDER BY part_key ASC`
          )
          .all(`%${hostId}%`)
        for (const row of rows) {
          if (
            row &&
            typeof row === 'object' &&
            'part_key' in row &&
            typeof row.part_key === 'string' &&
            'content_hash' in row &&
            typeof row.content_hash === 'string'
          ) {
            partHashes.push([row.part_key, row.content_hash])
          }
        }
      }
      return { sessionJson, partHashes }
    } finally {
      opened.db.close()
    }
  } finally {
    admission.release()
  }
}

/** Flushes desktop's pending session writes before inspecting `profile-state.db`. */
export async function flushDesktopSession(page: Page): Promise<void> {
  await page.evaluate(() => window.api.session.flush())
}
