// A profile the switch-on build wrote opens in the last shipped release, and survives alternating on, release, on, release.
// Covers every saved tab kind: a split, renamed and pinned terminal, an editor, a browser and a chat tab.
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import {
  _electron as electron,
  type ElectronApplication,
  type Page
} from '@stablyai/playwright-test'
import { test, expect } from './electron-app/orca-app'
import { TEST_REPO_PATH_FILE } from './global-setup'
import { attachRepoAndOpenTerminal, createRestartSession } from './electron-app/orca-restart'
import { closeElectronAppForE2E } from './electron-app/electron-process-shutdown'
import { createElectronHomeIsolation } from '../e2e/desktop/electron-fixtures/electron-home-isolation'
import {
  cleanPackagedInheritedEnv,
  packagedExecutable,
  packagedExecutableMissing
} from './released-orca/packaged-old-orca'
import {
  countVisibleTerminalPanes,
  splitActiveTerminalPane,
  waitForActiveTerminalManager,
  waitForPaneCount
} from './terminals/terminal'
import { waitForActiveWorktree, waitForSessionReady } from '../e2e/desktop/renderer-probes/store'
import { getElectronIsolatedKeychainArgs } from '../e2e/desktop/electron-fixtures/electron-launch-args'
import { structuredAgentSessionCreateParams } from '../../src/shared/agent-session/lifecycle/operations/structured-agent-session-create'

test.describe.configure({ mode: 'serial' })

const TERMINAL_TITLE = 'downgrade-probe-tab'
const EDITOR_FILE = 'README.md'

type SavedTab = { kind: string; label: string; pinned: boolean }
type Shape = { tabs: SavedTab[]; panes: number }

const byKind = (left: SavedTab, right: SavedTab): number =>
  `${left.kind}:${left.label}`.localeCompare(`${right.kind}:${right.label}`)

async function storeShape(page: Page, worktreeId: string): Promise<Shape> {
  await waitForPaneCount(page, 2, 30_000).catch(() => {})
  const tabs = await page.evaluate(
    (id) =>
      (window.__store!.getState().unifiedTabsByWorktree[id] ?? []).map(
        (tab: {
          contentType: string
          label: string
          customLabel: string | null
          isPinned?: boolean
        }) => ({
          kind: tab.contentType,
          // Chat and browser labels follow their provider or page; their kind is what must survive.
          label:
            tab.contentType === 'agent-session' || tab.contentType === 'browser'
              ? ''
              : tab.customLabel || tab.label,
          pinned: tab.isPinned === true
        })
      ),
    worktreeId
  )
  return { tabs: tabs.sort(byKind), panes: await countVisibleTerminalPanes(page) }
}

type ReleaseTabs = { labels: string[]; pinned: string[]; count: number; panes: number }

/** The release exposes no store: read what it draws. Hidden windows get no animation frames, so poll by evaluate. */
async function releaseTabs(page: Page, terminalTitle: string): Promise<ReleaseTabs> {
  return page.evaluate((title) => {
    const tabs = [...document.querySelectorAll<HTMLElement>('[data-tab-id]')]
    // Only the shown terminal tab mounts its panes; tab activation uses pointerdown -> pointerup.
    const terminalTab = tabs.find((node) => (node.textContent ?? '').includes(title))
    if (terminalTab && terminalTab.dataset.active !== 'true') {
      const rect = terminalTab.getBoundingClientRect()
      const init = {
        bubbles: true,
        cancelable: true,
        button: 0,
        clientX: rect.left + rect.width / 2,
        clientY: rect.top + rect.height / 2,
        isPrimary: true,
        pointerId: 1
      }
      terminalTab.dispatchEvent(new PointerEvent('pointerdown', init))
      window.dispatchEvent(new PointerEvent('pointerup', init))
      terminalTab.click()
    }
    return {
      labels: tabs.map((node) => (node.textContent ?? '').trim()),
      pinned: tabs
        .filter((node) => node.dataset.pinned === 'true')
        .map((node) => (node.textContent ?? '').trim()),
      count: new Set(tabs.map((node) => node.dataset.tabId)).size,
      panes: document.querySelectorAll('.xterm').length
    }
  }, terminalTitle)
}

test('a switch-on profile opens in the last release, and survives alternating builds', async (// oxlint-disable-next-line no-empty-pattern -- owns every launch
{}, testInfo) => {
  test.skip(
    packagedExecutableMissing,
    'ORCA_CROSS_VERSION_PACKAGED_EXECUTABLE must point at a released Orca'
  )
  test.setTimeout(600_000)
  const repoPath = readFileSync(TEST_REPO_PATH_FILE, 'utf8').trim()
  test.skip(!repoPath || !existsSync(repoPath), 'no seeded repo')

  const session = createRestartSession(testInfo)
  // The release must run as shipped: a release that reads the startup setting would otherwise take main's path too.
  const releaseIsolation = createElectronHomeIsolation({
    inheritedEnv: cleanPackagedInheritedEnv(),
    launchEnv: {},
    extraEnv: {},
    userDataDir: session.userDataDir
  })
  const launchRelease = (): Promise<ElectronApplication> =>
    electron.launch({
      executablePath: packagedExecutable!,
      // Without these the hidden release blocks on a keychain prompt for the isolated home.
      args: getElectronIsolatedKeychainArgs(),
      env: {
        ...releaseIsolation.env,
        NODE_ENV: 'production',
        ORCA_BYPASS_SINGLE_INSTANCE_LOCK: '1',
        ORCA_E2E_HEADLESS: '1'
      }
    })
  const log: Record<string, Shape | ReleaseTabs> = {}
  let app: ElectronApplication | undefined
  try {
    // 1. Switch-on build writes a split, renamed, pinned terminal, an editor, a browser and a chat tab.
    const first = await session.launch()
    app = first.app
    const worktreeId = await attachRepoAndOpenTerminal(first.page, repoPath)
    await waitForSessionReady(first.page)
    await waitForActiveWorktree(first.page)
    await waitForActiveTerminalManager(first.page, 30_000)
    await splitActiveTerminalPane(first.page, 'vertical')
    await waitForPaneCount(first.page, 2, 30_000)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: restored layout-owner e2e; the value is read from the app under test and the assertion that follows checks its shape.
    const tabId = await first.page.evaluate(() => window.__store!.getState().activeTabId as string)
    await first.page.evaluate(
      ([id, title]) => window.__store!.getState().setTabCustomTitle(id, title),
      [tabId, TERMINAL_TITLE]
    )
    // Pin as a user does: the tab menu sends the pin to main; the store action alone edits only the window's copy.
    await first.page.locator(`[data-tab-id="${tabId}"]`).click({ button: 'right', force: true })
    await first.page.getByRole('menuitem', { name: 'Pin Tab' }).click()
    await first.page.evaluate(
      ({ id, file }) => {
        const state = window.__store!.getState()
        state.openFile({
          filePath: file,
          relativePath: file.split('/').pop()!,
          worktreeId: id,
          language: 'markdown',
          mode: 'edit'
        })
        state.createBrowserTab(id, 'about:blank', { activate: false })
      },
      { id: worktreeId, file: path.join(repoPath, EDITOR_FILE) }
    )
    const sessionId = `claude_${randomUUID().replaceAll('-', '_')}`
    const chatParams = structuredAgentSessionCreateParams({
      sessionId,
      worktree: `id:${worktreeId}`,
      agent: 'claude',
      randomUuid: randomUUID
    })
    // Send through desktop IPC so clientCapabilities create the chat at rest (CI runners have no claude CLI).
    const chatCreated = await first.page.evaluate(
      (params) => window.api.runtime.call({ method: 'agentSession.create', params }),
      chatParams
    )
    expect(chatCreated).toMatchObject({ ok: true, result: { ok: true } })
    const written: Shape = {
      tabs: [
        { kind: 'agent-session', label: '', pinned: false },
        { kind: 'browser', label: '', pinned: false },
        { kind: 'editor', label: EDITOR_FILE, pinned: false },
        { kind: 'terminal', label: TERMINAL_TITLE, pinned: true }
      ],
      panes: 2
    }
    await expect
      .poll(() => storeShape(first.page, worktreeId), { timeout: 60_000 })
      .toEqual(written)
    log.onWrite = await storeShape(first.page, worktreeId)
    await closeElectronAppForE2E(app, { cleanupDaemonsForUserDataDir: session.userDataDir })
    app = undefined

    for (const round of [1, 2]) {
      // 2. The last release opens it.
      app = await launchRelease()
      const releasePage = await app.firstWindow({ timeout: 120_000 })
      await releasePage.waitForLoadState('domcontentloaded')
      await expect
        .poll(
          async () => {
            const drawn = await releaseTabs(releasePage, TERMINAL_TITLE)
            log[`release${round}`] = drawn
            return {
              count: drawn.count,
              terminal: drawn.labels.some((label) => label.includes(TERMINAL_TITLE)),
              editor: drawn.labels.some((label) => label.includes(EDITOR_FILE)),
              pinned: drawn.pinned.some((label) => label.includes(TERMINAL_TITLE)),
              split: drawn.panes >= 2
            }
          },
          { timeout: 90_000, message: `release round ${round} lost a saved tab` }
        )
        .toEqual({
          count: written.tabs.length,
          terminal: true,
          editor: true,
          pinned: true,
          split: true
        })
      await closeElectronAppForE2E(app, { cleanupDaemonsForUserDataDir: session.userDataDir })
      app = undefined
      // 3. Back on the switch-on build.
      const again = await session.launch()
      app = again.app
      await waitForSessionReady(again.page)
      await expect
        .poll(() => storeShape(again.page, worktreeId), { timeout: 60_000 })
        .toEqual(written)
      log[`on${round}`] = await storeShape(again.page, worktreeId)
      await closeElectronAppForE2E(app, { cleanupDaemonsForUserDataDir: session.userDataDir })
      app = undefined
    }
  } finally {
    await testInfo.attach('downgrade-shapes', {
      body: JSON.stringify(log, null, 2),
      contentType: 'application/json'
    })
    console.log('[downgrade-probe]', JSON.stringify(log))
    await session.dispose(app)
  }
})
