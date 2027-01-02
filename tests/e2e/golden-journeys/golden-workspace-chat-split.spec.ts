import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, type Page } from '@stablyai/playwright-test'
import { z } from 'zod'
import { removeTree } from '#shared/file-write/windows-transient-lock-removal'
import { test } from '../desktop/electron-fixtures/orca-app'
import { waitForSessionReady } from '../desktop/renderer-probes/store'
import { openNewTabMenu } from '../terminal/layout/terminal-tab-menu'
import { dismissSetupScriptPrompts } from '../workspaces/sidebar/sidebar-setup-prompt'
import { configureGoldenStubAgent, getGoldenStubAgentLaunchEnv } from './golden-stub-agent'

test.use({ launchEnv: getGoldenStubAgentLaunchEnv() })

test('adds workspace chats to a grid without replacing drafts, then removes a view @golden', async ({
  electronApp,
  orcaPage: page,
  registerPostElectronShutdownCleanup
}, testInfo) => {
  if (process.platform === 'win32' && testInfo.timeout === 120_000) {
    // Cold startup and four chat launches can exhaust the default budget on Windows.
    test.setTimeout(180_000)
  }
  await page.setViewportSize({ width: 1440, height: 1000 })
  await waitForSessionReady(page)
  await dismissSetupScriptPrompts(page)
  await configureGoldenStubAgent(page, { agent: 'claude' })
  await page.evaluate(() =>
    window.__store!.getState().updateSettings({
      uiLanguage: 'en',
      sidebarSectionsIntro: 'dismissed',
      agentCliUpdateMode: 'off',
      nativeChatProviders: { claude: true },
      hostSettingOverrides: { local: { displayLabel: 'Local test host' } }
    })
  )
  const worktreeIds = await page.evaluate(() =>
    Object.values(window.__store!.getState().worktreesByRepo)
      .flat()
      .slice(0, 2)
      .map((worktree) => worktree.id)
  )
  expect(worktreeIds).toHaveLength(2)
  const folderRoot = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'orca-chat-split-')))
  registerPostElectronShutdownCleanup(() => removeTree(folderRoot))
  const group = await page.evaluate(() =>
    window.__store!.getState().createProjectGroup('Split chats', 'local')
  )
  if (!group) {
    throw new Error('Could not create the folder workspace group')
  }
  for (const name of ['Docs', 'QA']) {
    const folderPath = path.join(folderRoot, name)
    mkdirSync(folderPath)
    const result = await page.evaluate((args) => window.api.folderWorkspaces.create(args), {
      projectGroupId: group.id,
      name,
      folderPath,
      runHooks: false
    })
    worktreeIds.push(`folder:${result.folderWorkspace.id}`)
  }
  await page.evaluate(() =>
    window
      .__store!.getState()
      .fetchFolderWorkspaces({ runtimeEnvironmentId: null, throwOnError: true })
  )
  const row = (index: number) =>
    page.locator(`[role="option"][data-worktree-id="${worktreeIds[index]}"]`)
  const chats = page.locator('[data-native-chat-root="true"]:visible')
  for (const index of worktreeIds.keys()) {
    await row(index).click()
    await expect(row(index)).toHaveAttribute('aria-current', 'page')
    await openNewTabMenu(page)
    await page
      .getByRole('menuitem', { name: /^Claude(?:\s|$)/i })
      .first()
      .click()
    await expect(chats.getByRole('textbox')).toBeVisible()
  }
  // The visible overlay can still belong to a previous tab while a chat opens.
  const tabIds = await page.evaluate((ids) => {
    const state = window.__store!.getState()
    return ids.map(
      (id) =>
        state.groupsByWorktree[id]?.find((group) => group.id === state.activeGroupIdByWorktree[id])
          ?.activeTabId
    )
  }, worktreeIds)
  const editor = (index: number) =>
    page
      .locator(`[data-structured-agent-session-overlay-tab-id="${tabIds[index]}"]:visible`)
      .getByRole('textbox')
  const split = page.locator('[data-workspace-chat-split]')
  const visibleBadges = page.getByRole('img', { name: 'Chat visible in split view', exact: true })
  await expect(visibleBadges).toHaveCount(0)
  await row(0).click()
  await editor(0).fill('First workspace draft')
  await row(1).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'View chats side by side', exact: true }).click()
  await expect(chats).toHaveCount(2)
  await expect(visibleBadges).toHaveCount(2)
  await expect(editor(0)).toHaveText('First workspace draft')
  await editor(1).fill('Second workspace draft')

  await row(2).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Add chat to split view', exact: true }).click()
  await expect(chats).toHaveCount(3)
  await expect(editor(0)).toHaveText('First workspace draft')
  await expect(editor(1)).toHaveText('Second workspace draft')
  await editor(2).fill('Folder workspace draft')
  await row(3).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Add chat to split view', exact: true }).click()
  await expect(chats).toHaveCount(4)
  await expect(visibleBadges).toHaveCount(4)
  await expect(page.getByRole('button', { name: 'Arrange chats in a grid' })).toHaveAttribute(
    'aria-pressed',
    'true'
  )
  const boxes = await split.locator('section').evaluateAll((sections) =>
    sections.map((section) => {
      const { x, y } = section.getBoundingClientRect()
      return [Math.round(x), Math.round(y)]
    })
  )
  expect(boxes).toHaveLength(4)
  expect(new Set(boxes.map(([x, y]) => `${x},${y}`)).size).toBe(4)
  expect(new Set(boxes.map(([x]) => x)).size).toBe(2)
  expect(new Set(boxes.map(([, y]) => y)).size).toBe(2)
  await test.step('keep the send button and workspace identity reachable in a small window', async () => {
    await page.setViewportSize({ width: 800, height: 640 })
    await split.getByRole('button', { name: 'Stack chats vertically' }).click()
    const send = chats.getByRole('button', { name: 'Send', exact: true })
    await expect(send).toHaveCount(4)
    for (const button of await send.all()) {
      await expect(button).toBeInViewport({ ratio: 1 })
    }
    await split.getByRole('button', { name: 'Show chats side by side' }).click()
    await split
      .getByRole('button', { name: /Chat actions for/ })
      .first()
      .click()
    await expect(page.getByRole('menuitem').filter({ hasText: 'Local test host' })).toBeVisible()
    await page.keyboard.press('Escape')
    await page.setViewportSize({ width: 1440, height: 1000 })
    await expect
      .poll(() =>
        split
          .locator('section')
          .evaluateAll(
            (panes) => new Set(panes.map((pane) => pane.getBoundingClientRect().left)).size
          )
      )
      .toBe(4)
    await expect(editor(1)).toHaveText('Second workspace draft')
    await split.getByRole('button', { name: 'Arrange chats in a grid' }).click()
  })
  await test.step('switch workspaces, navigate history and change tabs without clicking again', async () => {
    const win = await electronApp.browserWindow(page)
    const rows = await page
      .locator('[role="option"][data-worktree-id]')
      .evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-worktree-id')))
    await editor(0).click()
    for (const index of [1, 2, 3, 0, 1, 0]) {
      const position = rows.indexOf(worktreeIds[index]!)
      expect(position).toBeGreaterThanOrEqual(0)
      await win.evaluate(
        (window, i) => window.webContents.send('ui:jumpToWorktreeIndex', i),
        position
      )
      await expect(row(index)).toHaveAttribute('aria-current', 'page')
      await expect(editor(index)).toBeFocused()
    }
    for (const [direction, index] of [
      ['back', 1],
      ['forward', 0]
    ] as const) {
      await win.evaluate(
        (window, dir) => window.webContents.send('ui:worktreeHistoryNavigate', dir),
        direction
      )
      await expect(row(index)).toHaveAttribute('aria-current', 'page')
      await expect(editor(index)).toBeFocused()
    }

    const tabs = await page.evaluate((id) => {
      const state = window.__store!.getState()
      return (
        state.groupsByWorktree[id]?.find((group) => group.id === state.activeGroupIdByWorktree[id])
          ?.tabOrder ?? []
      )
    }, worktreeIds[0]!)
    const chat = tabs.indexOf(tabIds[0]!)
    const other = tabs.findIndex((id) => id !== tabIds[0])
    expect(chat).toBeGreaterThanOrEqual(0)
    expect(other).toBeGreaterThanOrEqual(0)
    await win.evaluate((window, i) => window.webContents.send('ui:jumpToTabIndex', i), other)
    await expect(split).toHaveCount(0)
    await expect(visibleBadges).toHaveCount(0)
    await win.evaluate((window, i) => window.webContents.send('ui:jumpToTabIndex', i), chat)
    await expect(visibleBadges).toHaveCount(4)
    await expect(editor(0)).toHaveText('First workspace draft')
    await expect(editor(1)).toHaveText('Second workspace draft')
    await expect(editor(2)).toHaveText('Folder workspace draft')
  })
  await page.screenshot({ path: testInfo.outputPath('workspace-chat-split-badges.png') })

  await editor(2).click()
  await expect(row(2)).toHaveAttribute('aria-current', 'page')
  await split
    .locator('section')
    .nth(2)
    .getByRole('button', { name: 'Remove chat from split view', exact: true })
    .click()
  await expect(chats).toHaveCount(3)
  await expect(
    row(2).getByRole('img', { name: 'Chat visible in split view', exact: true })
  ).toHaveCount(0)
  await expect(visibleBadges).toHaveCount(3)
  await expect(row(3)).toHaveAttribute('aria-current', 'page')
  await expect(editor(0)).toHaveText('First workspace draft')
  await expect(editor(1)).toHaveText('Second workspace draft')
  await row(2).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Add chat to split view', exact: true }).click()
  await expect(chats).toHaveCount(4)
  await expect(visibleBadges).toHaveCount(4)
  await expect(editor(2)).toHaveText('Folder workspace draft')
  await editor(2).click()
  await page.getByRole('button', { name: 'Close split view', exact: true }).click()
  await expect(visibleBadges).toHaveCount(0)
  await expect(editor(2)).toHaveText('Folder workspace draft')
})

async function createBotHome(page: Page, name: string): Promise<void> {
  const reply = await page.evaluate(
    (name) => window.api.runtime.call({ method: 'bots.create', params: { name, agent: 'claude' } }),
    name
  )
  if (!reply.ok) {
    throw new Error(`Could not create a bot: ${JSON.stringify(reply)}`)
  }
}

test('adds bot chats from the bot row menu and preserves their drafts @golden', async ({
  orcaPage: page
}, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 1000 })
  await waitForSessionReady(page)
  await dismissSetupScriptPrompts(page)
  await configureGoldenStubAgent(page, { agent: 'claude' })
  await page.evaluate(() =>
    window.__store!.getState().updateSettings({
      uiLanguage: 'en',
      sidebarSectionsIntro: 'dismissed',
      agentCliUpdateMode: 'off',
      hostSettingOverrides: { local: { displayLabel: 'Local test host' } }
    })
  )
  const names = ['Jesus', 'Edith', 'Pepper']
  for (const name of names) {
    await createBotHome(page, name)
  }
  // Bots are listed in the Bots section, not as workspace rows.
  const botRow = (name: string) =>
    page.locator('[data-bot-sidebar-entry]').getByText(name, { exact: true }).first()
  const tabIds: string[] = []
  // Opening a bot selects its existing Home chat. Track that exact editor across the split.
  for (const name of names) {
    await botRow(name).click()
    const home = page
      .locator('[data-structured-agent-session-overlay-tab-id]:visible')
      .filter({ has: page.getByText(name, { exact: true }) })
    await expect(home.getByRole('textbox')).toBeVisible()
    tabIds.push(
      z
        .string()
        .min(1)
        .parse(await home.getAttribute('data-structured-agent-session-overlay-tab-id'))
    )
  }
  const workspaceRow = page.locator('[role="option"][data-worktree-id]').first()
  const visibleBadges = page.getByRole('img', { name: 'Chat visible in split view', exact: true })
  const chats = page.locator('[data-native-chat-root="true"]:visible')
  const editor = (index: number) =>
    page
      .locator(`[data-structured-agent-session-overlay-tab-id="${tabIds[index]}"]:visible`)
      .getByRole('textbox')

  await botRow('Jesus').click()
  await editor(0).fill('Jesus draft')
  await botRow('Edith').click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'View chats side by side', exact: true }).click()
  await expect(chats).toHaveCount(2)
  await expect(visibleBadges).toHaveCount(2)
  const narrow = await page.addStyleTag({
    content:
      '[data-worktree-card-surface]:has([data-workspace-chat-split-visible]) { max-width: 12rem }'
  })
  try {
    await expect(visibleBadges.first().getByText('In split', { exact: true })).toHaveCSS(
      'width',
      '1px'
    )
    await expect(visibleBadges.first().locator('svg')).toBeVisible()
  } finally {
    await narrow.evaluate((style) => {
      style.parentNode?.removeChild(style)
    })
  }
  await expect(editor(0)).toHaveText('Jesus draft')
  await editor(1).fill('Edith draft')

  // Clicking either bot in the split keeps both chats on screen.
  await botRow('Edith').click()
  await expect(chats).toHaveCount(2)
  await botRow('Jesus').click()
  await expect(chats).toHaveCount(2)
  await expect(editor(0)).toHaveText('Jesus draft')
  await expect(editor(1)).toHaveText('Edith draft')

  await botRow('Pepper').click()
  await expect(visibleBadges).toHaveCount(0)
  await botRow('Edith').click({ button: 'right' })
  await expect(
    page.getByRole('menuitem', { name: 'Replace hidden split view', exact: true })
  ).toBeVisible()
  await page.keyboard.press('Escape')
  await botRow('Jesus').click()
  await expect(visibleBadges).toHaveCount(2)
  await expect(editor(0)).toHaveText('Jesus draft')
  await expect(editor(1)).toHaveText('Edith draft')
  await page.screenshot({ path: testInfo.outputPath('two-bot-chat-split.png') })

  await botRow('Pepper').click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Add chat to split view', exact: true }).click()
  await expect(chats).toHaveCount(3)
  await expect(visibleBadges).toHaveCount(3)
  await expect(page.locator('[data-workspace-chat-split]')).toHaveAttribute(
    'data-workspace-chat-split',
    'grid'
  )
  await editor(2).fill('Pepper draft')
  await expect(editor(0)).toHaveText('Jesus draft')
  await expect(editor(1)).toHaveText('Edith draft')
  await page.screenshot({ path: testInfo.outputPath('three-bot-chat-grid.png') })

  // A workspace outside the split hides it, as for workspace rows.
  const split = page.locator('[data-workspace-chat-split]')
  await workspaceRow.click()
  await expect(split).toHaveCount(0)
  await expect(visibleBadges).toHaveCount(0)
  await botRow('Edith').click()
  await expect(split).toBeVisible()
  await expect(chats).toHaveCount(3)
  await expect(visibleBadges).toHaveCount(3)
  await expect(editor(2)).toHaveText('Pepper draft')
})
