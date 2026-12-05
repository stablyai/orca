import type { ElectronApplication } from '@stablyai/playwright-test'

export type BotIsolationProbeResult = {
  readonly mainBotHostReads: number
  readonly mainBotHostReadMethods: readonly string[]
  readonly mainBotHomeLayoutFrames: number
  readonly mainBotTranscriptEvents: number
  readonly botWindowHomeLayoutFrames: number
  readonly botWindowTranscriptEvents: number
}

type BotIsolationProbeHandle = {
  stop: () => BotIsolationProbeResult
}

declare global {
  var __mwBotIsolationProbe: BotIsolationProbeHandle | undefined
}

/**
 * Spy on both main's and the bot window's renderer IPC to verify §9.4 isolation with a positive control:
 * - zero per-bot host RPC reads from main's renderer
 * - zero layout frames for the bot's home delivered to main's renderer
 * - zero transcript events for the bot's chats delivered to main's renderer
 * - positive control: the exact same transcript matcher observes > 0 events on the bot window
 */
export async function startBotWindowIsolationProbe(
  app: ElectronApplication,
  params: {
    readonly botId: string
    readonly botHomeKey: string
    readonly botWindowKey: string
    readonly botSessionIds: readonly string[]
  }
): Promise<void> {
  await app.evaluate(async ({ BrowserWindow, ipcMain }, target) => {
    globalThis.__mwBotIsolationProbe?.stop()

    let mainWin: Electron.BrowserWindow | null = null
    let botWin: Electron.BrowserWindow | null = null
    for (const win of BrowserWindow.getAllWindows()) {
      if (win.isDestroyed()) {
        continue
      }
      const key = await win.webContents
        .executeJavaScript('window.api?.ownership?.windowKey ?? "main"')
        .catch(() => null)
      if (key === 'main') {
        mainWin = win
      } else if (key === target.botWindowKey) {
        botWin = win
      }
    }
    if (!mainWin) {
      throw new Error('Could not locate main BrowserWindow for bot isolation probe')
    }
    if (!botWin) {
      throw new Error(
        `Could not locate bot BrowserWindow "${target.botWindowKey}" for isolation probe`
      )
    }

    const mainWcId = mainWin.webContents.id
    const botWcId = botWin.webContents.id
    const botSessionSet = new Set(target.botSessionIds)
    const mainBotHostReadMethods: string[] = []
    let mainBotHomeLayoutFrames = 0
    let mainBotTranscriptEvents = 0
    let botWindowHomeLayoutFrames = 0
    let botWindowTranscriptEvents = 0

    type InvokeHandler = (event: Electron.IpcMainInvokeEvent, ...args: unknown[]) => unknown
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Electron stores ipcMain.handle callbacks in _invokeHandlers on ipcMain.
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, InvokeHandler> })
      ._invokeHandlers
    const origRuntimeCall = handlers.get('runtime:call')
    const origRuntimeSubscribe = handlers.get('runtime:subscribe')
    const mainTranscriptSubChannels = new Set<string>()
    const mainLayoutSubChannels = new Set<string>()
    const botTranscriptSubChannels = new Set<string>()
    const botLayoutSubChannels = new Set<string>()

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
        const senderId = event.sender.id
        if (
          (senderId === mainWcId || senderId === botWcId) &&
          rawArgs &&
          typeof rawArgs === 'object'
        ) {
          const method =
            'method' in rawArgs && typeof rawArgs.method === 'string' ? rawArgs.method : ''
          const subId =
            'subscriptionId' in rawArgs && typeof rawArgs.subscriptionId === 'string'
              ? rawArgs.subscriptionId
              : ''
          const subParams = 'params' in rawArgs ? rawArgs.params : undefined
          const channel = subId ? `runtime:subscription:${subId}` : ''
          const layoutSet = senderId === mainWcId ? mainLayoutSubChannels : botLayoutSubChannels
          const transcriptSet =
            senderId === mainWcId ? mainTranscriptSubChannels : botTranscriptSubChannels
          if (channel && method.includes('layout')) {
            layoutSet.add(channel)
          }
          if (channel && method === 'agentSession.subscribe') {
            const serialized = (() => {
              try {
                return JSON.stringify(subParams ?? null)
              } catch {
                return ''
              }
            })()
            if (target.botSessionIds.some((id) => serialized.includes(id))) {
              transcriptSet.add(channel)
            }
          }
        }
        return origRuntimeSubscribe(event, rawArgs)
      })
    }

    const isRecord = (value: unknown): value is Record<string, unknown> =>
      Boolean(value && typeof value === 'object')
    const classifySubscriptionFrame = (
      channel: string,
      envelope: unknown,
      layoutChannels: ReadonlySet<string>,
      transcriptChannels: ReadonlySet<string>
    ): { layout: boolean; transcript: boolean } => {
      if (!channel.startsWith('runtime:subscription:')) {
        return { layout: false, transcript: false }
      }
      const payload = isRecord(envelope) && 'result' in envelope ? envelope.result : envelope
      if (!isRecord(payload)) {
        return { layout: false, transcript: false }
      }
      const layout =
        (payload.type === 'workspace' && payload.key === target.botHomeKey) ||
        (payload.type === 'records' &&
          Array.isArray(payload.workspaces) &&
          payload.workspaces.some((ws) => isRecord(ws) && ws.key === target.botHomeKey)) ||
        (layoutChannels.has(channel) && payload.key === target.botHomeKey)
      const transcript =
        transcriptChannels.has(channel) ||
        (typeof payload.sessionId === 'string' &&
          botSessionSet.has(payload.sessionId) &&
          (payload.type === 'batch' || payload.type === 'snapshot' || payload.type === 'reset'))
      return { layout, transcript }
    }

    const origMainSend = mainWin.webContents.send.bind(mainWin.webContents)
    const wrappedMainSend: typeof mainWin.webContents.send = (channel, ...args) => {
      const hit = classifySubscriptionFrame(
        channel,
        args[0],
        mainLayoutSubChannels,
        mainTranscriptSubChannels
      )
      if (hit.layout) {
        mainBotHomeLayoutFrames += 1
      }
      if (hit.transcript) {
        mainBotTranscriptEvents += 1
      }
      return origMainSend(channel, ...args)
    }
    mainWin.webContents.send = wrappedMainSend

    const origBotSend = botWin.webContents.send.bind(botWin.webContents)
    const wrappedBotSend: typeof botWin.webContents.send = (channel, ...args) => {
      const hit = classifySubscriptionFrame(
        channel,
        args[0],
        botLayoutSubChannels,
        botTranscriptSubChannels
      )
      if (hit.layout) {
        botWindowHomeLayoutFrames += 1
      }
      if (hit.transcript) {
        botWindowTranscriptEvents += 1
      }
      return origBotSend(channel, ...args)
    }
    botWin.webContents.send = wrappedBotSend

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
          mainWin.webContents.send = origMainSend
        }
        if (botWin && !botWin.isDestroyed()) {
          botWin.webContents.send = origBotSend
        }
        delete globalThis.__mwBotIsolationProbe
        return {
          mainBotHostReads: mainBotHostReadMethods.length,
          mainBotHostReadMethods,
          mainBotHomeLayoutFrames,
          mainBotTranscriptEvents,
          botWindowHomeLayoutFrames,
          botWindowTranscriptEvents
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
