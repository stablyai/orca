import type { ElectronApplication } from '@stablyai/playwright-test'

export type BotIsolationProbeResult = {
  readonly mainBotHostReads: number
  readonly mainBotHostReadMethods: readonly string[]
  readonly mainBotHomeLayoutFrames: number
  readonly mainBotTranscriptEvents: number
}

type BotIsolationProbeHandle = {
  stop: () => BotIsolationProbeResult
}

declare global {
  var __mwBotIsolationProbe: BotIsolationProbeHandle | undefined
}

/**
 * Spy on main's renderer IPC to verify §9.4 isolation while a bot is popped out:
 * - zero per-bot host RPC reads from main's renderer
 * - zero layout frames for the bot's home delivered to main's renderer
 * - zero transcript events for the bot's chats delivered to main's renderer
 */
export async function startBotWindowIsolationProbe(
  app: ElectronApplication,
  params: {
    readonly botId: string
    readonly botHomeKey: string
    readonly botSessionIds: readonly string[]
  }
): Promise<void> {
  await app.evaluate(async ({ BrowserWindow, ipcMain }, target) => {
    globalThis.__mwBotIsolationProbe?.stop()

    let mainWin: Electron.BrowserWindow | null = null
    for (const win of BrowserWindow.getAllWindows()) {
      if (win.isDestroyed()) {
        continue
      }
      const key = await win.webContents
        .executeJavaScript('window.api?.ownership?.windowKey ?? "main"')
        .catch(() => null)
      if (key === 'main') {
        mainWin = win
        break
      }
    }
    if (!mainWin) {
      throw new Error('Could not locate main BrowserWindow for bot isolation probe')
    }

    const mainWcId = mainWin.webContents.id
    const botSessionSet = new Set(target.botSessionIds)
    const mainBotHostReadMethods: string[] = []
    let mainBotHomeLayoutFrames = 0
    let mainBotTranscriptEvents = 0

    type InvokeHandler = (event: Electron.IpcMainInvokeEvent, ...args: unknown[]) => unknown
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Electron stores ipcMain.handle callbacks in _invokeHandlers on ipcMain.
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, InvokeHandler> })
      ._invokeHandlers
    const origRuntimeCall = handlers.get('runtime:call')
    const origRuntimeSubscribe = handlers.get('runtime:subscribe')
    const mainTranscriptSubChannels = new Set<string>()
    const mainLayoutSubChannels = new Set<string>()

    const isPerBotReadMethod = (method: string, callParams: unknown): boolean => {
      if (!method.startsWith('bots.')) {
        return false
      }
      // Catalog-wide listing (`bots.list`, `bots.roster`) is shared across all windows (§9.3).
      if (method === 'bots.list' || method === 'bots.roster') {
        return false
      }
      const serialized = (() => {
        try {
          return JSON.stringify(callParams ?? null)
        } catch {
          return ''
        }
      })()
      if (serialized.includes(target.botId) || serialized.includes(target.botHomeKey)) {
        return true
      }
      return method === 'bots.chatTree' || method === 'bots.chats.own' || method === 'bots.chats'
    }

    if (origRuntimeCall) {
      ipcMain.removeHandler('runtime:call')
      ipcMain.handle('runtime:call', (event, rawArgs: unknown) => {
        if (event.sender.id === mainWcId && rawArgs && typeof rawArgs === 'object') {
          const method =
            'method' in rawArgs && typeof rawArgs.method === 'string' ? rawArgs.method : ''
          const callParams = 'params' in rawArgs ? rawArgs.params : undefined
          if (isPerBotReadMethod(method, callParams)) {
            mainBotHostReadMethods.push(method)
          }
        }
        return origRuntimeCall(event, rawArgs)
      })
    }

    if (origRuntimeSubscribe) {
      ipcMain.removeHandler('runtime:subscribe')
      ipcMain.handle('runtime:subscribe', (event, rawArgs: unknown) => {
        if (event.sender.id === mainWcId && rawArgs && typeof rawArgs === 'object') {
          const method =
            'method' in rawArgs && typeof rawArgs.method === 'string' ? rawArgs.method : ''
          const subId =
            'subscriptionId' in rawArgs && typeof rawArgs.subscriptionId === 'string'
              ? rawArgs.subscriptionId
              : ''
          const subParams = 'params' in rawArgs ? rawArgs.params : undefined
          const channel = subId ? `runtime:subscription:${subId}` : ''
          if (channel && method.includes('layout')) {
            mainLayoutSubChannels.add(channel)
          }
          if (channel && method.includes('agentSession')) {
            const serialized = (() => {
              try {
                return JSON.stringify(subParams ?? null)
              } catch {
                return ''
              }
            })()
            if (target.botSessionIds.some((id) => serialized.includes(id))) {
              mainTranscriptSubChannels.add(channel)
            }
          }
        }
        return origRuntimeSubscribe(event, rawArgs)
      })
    }

    const origSend = mainWin.webContents.send.bind(mainWin.webContents)
    const isRecord = (value: unknown): value is Record<string, unknown> =>
      Boolean(value && typeof value === 'object')
    const wrappedSend: typeof mainWin.webContents.send = (channel, ...args) => {
      if (channel.startsWith('runtime:subscription:')) {
        const envelope = args[0]
        const payload = isRecord(envelope) && 'result' in envelope ? envelope.result : envelope
        if (isRecord(payload)) {
          if (
            (payload.type === 'workspace' && payload.key === target.botHomeKey) ||
            (payload.type === 'records' &&
              Array.isArray(payload.workspaces) &&
              payload.workspaces.some((ws) => isRecord(ws) && ws.key === target.botHomeKey)) ||
            (mainLayoutSubChannels.has(channel) && payload.key === target.botHomeKey)
          ) {
            mainBotHomeLayoutFrames += 1
          }
          if (mainTranscriptSubChannels.has(channel)) {
            mainBotTranscriptEvents += 1
          } else if (
            typeof payload.sessionId === 'string' &&
            botSessionSet.has(payload.sessionId) &&
            (payload.type === 'entry' ||
              payload.type === 'entries' ||
              payload.type === 'delta' ||
              payload.type === 'transcript' ||
              payload.kind === 'message' ||
              payload.kind === 'delta' ||
              'message' in payload)
          ) {
            mainBotTranscriptEvents += 1
          }
        }
      }
      return origSend(channel, ...args)
    }
    mainWin.webContents.send = wrappedSend

    globalThis.__mwBotIsolationProbe = {
      stop: () => {
        if (origRuntimeCall) {
          ipcMain.removeHandler('runtime:call')
          ipcMain.handle('runtime:call', origRuntimeCall)
        }
        if (origRuntimeSubscribe) {
          ipcMain.removeHandler('runtime:subscribe')
          ipcMain.handle('runtime:subscribe', origRuntimeSubscribe)
        }
        if (mainWin && !mainWin.isDestroyed()) {
          mainWin.webContents.send = origSend
        }
        delete globalThis.__mwBotIsolationProbe
        return {
          mainBotHostReads: mainBotHostReadMethods.length,
          mainBotHostReadMethods,
          mainBotHomeLayoutFrames,
          mainBotTranscriptEvents
        }
      }
    }
  }, params)
}

export async function stopBotWindowIsolationProbe(
  app: ElectronApplication
): Promise<BotIsolationProbeResult> {
  return app.evaluate(() => {
    const probe = globalThis.__mwBotIsolationProbe
    if (!probe) {
      throw new Error('Bot window isolation probe was not started')
    }
    return probe.stop()
  })
}
