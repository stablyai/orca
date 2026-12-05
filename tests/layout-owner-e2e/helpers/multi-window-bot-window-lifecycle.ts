import type { ElectronApplication, Page } from '@stablyai/playwright-test'
import { expect } from './orca-app'

export async function findPageByWindowKey(
  app: ElectronApplication,
  windowKey: string
): Promise<Page> {
  let matched: Page | null = null
  await expect
    .poll(
      async () => {
        for (const candidate of app.windows()) {
          if (candidate.isClosed()) {
            continue
          }
          const key = await candidate
            .evaluate(() => window.api?.ownership?.windowKey ?? 'main')
            .catch(() => null)
          if (key === windowKey) {
            matched = candidate
            return true
          }
        }
        return false
      },
      { timeout: 30_000, message: `Window "${windowKey}" did not appear` }
    )
    .toBe(true)
  return matched!
}

export async function mountShellTerminal(
  page: Page,
  worktreeId: string,
  seedCommand?: string
): Promise<string> {
  await page.evaluate((id) => {
    const store = window.__store!.getState()
    store.setActiveView('terminal')
    store.setActiveWorktree(id)
  }, worktreeId)

  const tabId = await page.evaluate((id) => {
    const store = window.__store!.getState()
    const existing = store.tabsByWorktree[id] ?? []
    if (existing.length > 0) {
      store.setActiveTab(existing[0]!.id)
      return existing[0]!.id
    }
    const created = store.createTab(id, undefined, '/bin/sh')
    store.setActiveTab(created.id)
    return created.id
  }, worktreeId)

  let ptyId: string | null = null
  await expect
    .poll(
      async () => {
        ptyId = await page.evaluate((id) => {
          const manager = window.__paneManagers?.get(id)
          const pane = manager?.getActivePane?.() ?? manager?.getPanes?.()[0]
          return pane?.container?.dataset?.ptyId ?? null
        }, tabId)
        return ptyId
      },
      { timeout: 30_000, message: `Terminal tab "${tabId}" never bound a PTY` }
    )
    .not.toBeNull()
  if (seedCommand) {
    await page.evaluate(
      ({ id, cmd }) => {
        window.api.pty.write(id, `${cmd}\r`, 'driving')
      },
      { id: ptyId!, cmd: seedCommand }
    )
    await expect
      .poll(
        () =>
          page.evaluate((id) => {
            const manager = window.__paneManagers?.get(id)
            const pane = manager?.getActivePane?.() ?? manager?.getPanes?.()[0]
            return pane?.terminal?.buffer?.active?.length ?? 0
          }, tabId),
        { timeout: 15_000, message: `Seeded terminal "${tabId}" never wrote buffer output` }
      )
      .toBeGreaterThan(1)
  }
  return ptyId!
}

async function claimPopoutWindow(
  mainPage: Page,
  claimItem:
    | {
        readonly kind: 'bot'
        readonly hostId: 'local'
        readonly homeWorkspaceKey: string
        readonly botId: string
      }
    | {
        readonly kind: 'workspace'
        readonly hostId: 'local'
        readonly workspaceKey: string
      }
): Promise<string> {
  const claimResult = await mainPage.evaluate(async (item) => {
    const response = await window.api.runtime.call({
      method: 'window.claim',
      params: { item, target: 'new-window', cause: 'user', select: true }
    })
    const raw =
      response && typeof response === 'object' && 'result' in response ? response.result : null
    if (
      raw &&
      typeof raw === 'object' &&
      'ok' in raw &&
      raw.ok === true &&
      'windowKey' in raw &&
      typeof raw.windowKey === 'string'
    ) {
      return { ok: true as const, windowKey: raw.windowKey }
    }
    return { ok: false as const, raw }
  }, claimItem)
  if (!claimResult.ok) {
    throw new Error(
      `window.claim failed for ${JSON.stringify(claimItem)}: ${JSON.stringify(claimResult)}`
    )
  }
  return claimResult.windowKey
}

async function readWindowOpenTiming(
  app: ElectronApplication,
  page: Page,
  windowKey: string,
  firstFrameAt: number
): Promise<{ openMs: number; bootMarks: Record<string, number> }> {
  const createdAt = await app.evaluate(async ({ BrowserWindow }, targetKey) => {
    const map = globalThis.__mwCreatedByWebContentsId
    for (const win of BrowserWindow.getAllWindows()) {
      if (win.isDestroyed()) {
        continue
      }
      const key = await win.webContents
        .executeJavaScript('window.api?.ownership?.windowKey ?? "main"')
        .catch(() => null)
      if (key === targetKey) {
        return map?.get(win.webContents.id) ?? null
      }
    }
    return null
  }, windowKey)
  if (createdAt === null) {
    throw new Error(`Missing browser-window-created timestamp for ${windowKey}`)
  }
  const rawMarks = await page
    .evaluate(() => window.__mwBootMarks ?? {})
    .catch((): Record<string, number> => ({}))
  const bootMarks = Object.fromEntries(
    Object.entries(rawMarks).map(([k, v]) => [k, Math.round(v - createdAt)])
  )
  return { openMs: Math.round(firstFrameAt - createdAt), bootMarks }
}

export async function openBotPopoutAndMeasure(
  app: ElectronApplication,
  mainPage: Page,
  claimItem: {
    readonly kind: 'bot'
    readonly hostId: 'local'
    readonly homeWorkspaceKey: string
    readonly botId: string
  }
): Promise<{ windowKey: string; page: Page; openMs: number; bootMarks: Record<string, number> }> {
  const windowKey = await claimPopoutWindow(mainPage, claimItem)
  const botPage = await findPageByWindowKey(app, windowKey)
  await botPage.waitForLoadState('domcontentloaded')

  let firstFrameAt: number | null = null
  await expect
    .poll(
      async () => {
        firstFrameAt = await botPage
          .evaluate(() =>
            typeof window.__mwFirstBotChatFrame === 'number' ? window.__mwFirstBotChatFrame : null
          )
          .catch(() => null)
        return firstFrameAt
      },
      { timeout: 30_000, message: `Bot window "${windowKey}" never painted its first chat frame` }
    )
    .not.toBeNull()

  const timing = await readWindowOpenTiming(app, botPage, windowKey, firstFrameAt!)
  return { windowKey, page: botPage, ...timing }
}

export async function openWorkspacePopoutAndMeasure(
  app: ElectronApplication,
  mainPage: Page,
  workspaceKey: string
): Promise<{ windowKey: string; page: Page; openMs: number; bootMarks: Record<string, number> }> {
  const windowKey = await claimPopoutWindow(mainPage, {
    kind: 'workspace',
    hostId: 'local',
    workspaceKey
  })
  const popoutPage = await findPageByWindowKey(app, windowKey)
  await popoutPage.waitForLoadState('domcontentloaded')

  let firstFrameAt: number | null = null
  await expect
    .poll(
      async () => {
        firstFrameAt = await popoutPage
          .evaluate(() =>
            typeof window.__mwFirstTerminalFrame === 'number' ? window.__mwFirstTerminalFrame : null
          )
          .catch(() => null)
        return firstFrameAt
      },
      {
        timeout: 30_000,
        message: `Workspace pop-out "${windowKey}" never painted its first terminal frame`
      }
    )
    .not.toBeNull()

  const timing = await readWindowOpenTiming(app, popoutPage, windowKey, firstFrameAt!)
  return { windowKey, page: popoutPage, ...timing }
}

export async function releaseWindowAndWaitClosed(
  app: ElectronApplication,
  mainPage: Page,
  windowKey: string
): Promise<void> {
  const released = await mainPage.evaluate(async (key) => {
    const response = await window.api.runtime.call({
      method: 'window.release',
      params: { windowKey: key }
    })
    const raw =
      response && typeof response === 'object' && 'result' in response ? response.result : null
    return Boolean(raw && typeof raw === 'object' && 'ok' in raw && raw.ok === true)
  }, windowKey)
  expect(released, `window.release failed for "${windowKey}"`).toBe(true)

  await expect
    .poll(
      async () => {
        for (const candidate of app.windows()) {
          if (candidate.isClosed()) {
            continue
          }
          const key = await candidate
            .evaluate(() => window.api?.ownership?.windowKey ?? 'main')
            .catch(() => null)
          if (key === windowKey) {
            return true
          }
        }
        return false
      },
      { timeout: 15_000, message: `Released window "${windowKey}" did not close` }
    )
    .toBe(false)
}
