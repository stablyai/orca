import { createServer } from 'node:http'
import { expect, type ElectronApplication, type Page } from '@stablyai/playwright-test'
import { getTerminalContent } from '../../terminal/layout/terminal-pane-identity'
import { execInTerminal } from '../../terminal/layout/terminal-pane-operations'

export type MoveFixtureServer = {
  readonly url: (step: number) => string
  readonly close: () => Promise<void>
}

export async function startMoveFixtureServer(): Promise<MoveFixtureServer> {
  const server = createServer((request, response) => {
    const step = (
      new URL(request.url ?? '/', 'http://127.0.0.1').pathname.split('/')[2] ?? '1'
    ).replace(/[^\w-]/g, '')
    response.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store'
    })
    response.end(
      `<!doctype html><html><head><title>Move Fixture ${step}</title></head><body><h1>Step ${step}</h1></body></html>`
    )
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') {
    throw new Error('Move fixture server has no TCP port')
  }
  const { port } = address
  return {
    url: (step) => `http://127.0.0.1:${port}/step/${step}`,
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve()))
      )
  }
}

export async function readShellPidInTerminal(
  page: Page,
  ptyId: string,
  tag: string
): Promise<string> {
  await execInTerminal(page, ptyId, `printf '%s%s\\n' '${tag}=' "$$"`)
  const pattern = new RegExp(`${tag}=(\\d+)`)
  let pid: string | null = null
  await expect
    .poll(
      async () => {
        const content = await getTerminalContent(page, 16_000)
        const match = pattern.exec(content)
        pid = match?.[1] ?? null
        return pid
      },
      { timeout: 20_000, message: `Shell PID marker ${tag} did not appear in terminal` }
    )
    .not.toBeNull()
  return pid!
}

export async function activateBrowserTabInWorkspace(
  page: Page,
  worktreeId: string,
  browserTabId: string
): Promise<void> {
  await expect
    .poll(
      () =>
        page.evaluate(
          ({ wt, tabId }) => {
            const store = window.__store?.getState()
            if (!store) {
              return false
            }
            store.setActiveView('terminal')
            store.setActiveWorktree(wt, undefined, { providesInitialSurface: true })
            const unified = (store.unifiedTabsByWorktree[wt] ?? []).find(
              (tab) => tab.contentType === 'browser' && tab.entityId === tabId
            )
            if (!unified) {
              return false
            }
            store.activateTab(unified.id)
            store.focusGroup(wt, unified.groupId)
            return true
          },
          { wt: worktreeId, tabId: browserTabId }
        ),
      { timeout: 20_000, message: `Browser tab "${browserTabId}" missing from "${worktreeId}"` }
    )
    .toBe(true)
}

export async function activateSimulatorTabInWorkspace(
  page: Page,
  worktreeId: string,
  simulatorTabId: string
): Promise<void> {
  await expect
    .poll(
      () =>
        page.evaluate(
          ({ wt, tabId }) => {
            const store = window.__store?.getState()
            if (!store) {
              return false
            }
            store.setActiveView('terminal')
            store.setActiveWorktree(wt, undefined, { providesInitialSurface: true })
            const unified = (store.unifiedTabsByWorktree[wt] ?? []).find(
              (tab) => tab.contentType === 'simulator' && tab.id === tabId
            )
            if (!unified) {
              return false
            }
            store.activateTab(unified.id)
            store.focusGroup(wt, unified.groupId)
            store.setActiveTabType('simulator', wt)
            return true
          },
          { wt: worktreeId, tabId: simulatorTabId }
        ),
      { timeout: 20_000, message: `Simulator tab "${simulatorTabId}" missing from "${worktreeId}"` }
    )
    .toBe(true)
}

export async function activateTerminalTabInWorkspace(
  page: Page,
  worktreeId: string,
  terminalTabId: string
): Promise<void> {
  await expect
    .poll(
      () =>
        page.evaluate(
          ({ wt, tabId }) => {
            const store = window.__store?.getState()
            if (!store) {
              return false
            }
            store.setActiveView('terminal')
            store.setActiveWorktree(wt, undefined, { providesInitialSurface: true })
            const unified = (store.unifiedTabsByWorktree[wt] ?? []).find(
              (tab) => tab.contentType === 'terminal' && tab.entityId === tabId
            )
            if (!unified) {
              return false
            }
            store.activateTab(unified.id)
            store.setActiveTab(tabId)
            store.focusGroup(wt, unified.groupId)
            store.setActiveTabType('terminal', wt)
            return true
          },
          { wt: worktreeId, tabId: terminalTabId }
        ),
      { timeout: 20_000, message: `Terminal tab "${terminalTabId}" missing from "${worktreeId}"` }
    )
    .toBe(true)
}

export async function waitForBrowserGuestReady(
  page: Page,
  browserTabId: string,
  browserPageId: string,
  expectedUrl: string
): Promise<number> {
  const selector = `[data-browser-overlay-tab-id="${browserTabId}"] webview`
  let guestWcId: number | null = null
  await expect
    .poll(
      async () => {
        const probe = await page.evaluate(
          async ({ sel, pageId }) => {
            const webview = document.querySelector<Electron.WebviewTag>(sel)
            if (!webview) {
              return { ready: false, url: null, wcId: null, registered: false }
            }
            try {
              const url = webview.getURL()
              const loading = webview.isLoading()
              const wcId = webview.getWebContentsId()
              const registered = await window.api.browser.isGuestRegistered({
                browserPageId: pageId,
                webContentsId: wcId
              })
              return { ready: !loading && registered, url, wcId, registered }
            } catch {
              return { ready: false, url: null, wcId: null, registered: false }
            }
          },
          { sel: selector, pageId: browserPageId }
        )
        if (probe.ready && probe.url === expectedUrl && typeof probe.wcId === 'number') {
          guestWcId = probe.wcId
          return true
        }
        return false
      },
      {
        timeout: 30_000,
        message: `Browser guest "${browserTabId}" did not finish loading "${expectedUrl}"`
      }
    )
    .toBe(true)
  return guestWcId!
}

export async function evalInBrowserGuest<T>(
  page: Page,
  browserTabId: string,
  expression: string
): Promise<T> {
  const selector = `[data-browser-overlay-tab-id="${browserTabId}"] webview`
  return page.evaluate(
    async ({ sel, expr }) => {
      const webview = document.querySelector<Electron.WebviewTag>(sel)
      if (!webview) {
        throw new Error(`Browser guest unavailable for selector ${sel}`)
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: executeJavaScript returns unknown; caller supplies the expected JSON shape.
      return (await webview.executeJavaScript(expr, true)) as T
    },
    { sel: selector, expr: expression }
  )
}

export async function waitForStoreBrowserUrl(
  page: Page,
  browserTabId: string,
  expectedUrl: string
): Promise<void> {
  await expect
    .poll(
      () =>
        page.evaluate(
          ({ tabId, url }) => {
            const pages = window.__store?.getState().browserPagesByWorkspace[tabId] ?? []
            return pages.some((entry) => entry.url === url)
          },
          { tabId: browserTabId, url: expectedUrl }
        ),
      {
        timeout: 20_000,
        message: `Store browserPagesByWorkspace["${browserTabId}"] never recorded "${expectedUrl}"`
      }
    )
    .toBe(true)
}

export async function waitForWebContentsDestroyed(
  app: ElectronApplication,
  webContentsId: number
): Promise<void> {
  await expect
    .poll(
      () =>
        app.evaluate(({ webContents }, id) => {
          const target = webContents.fromId(id)
          return target == null || target.isDestroyed()
        }, webContentsId),
      {
        timeout: 20_000,
        message: `Old browser guest webContents ${webContentsId} was not disposed`
      }
    )
    .toBe(true)
}
