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
  const tabIds: string[] = []
  const overlay = 'data-structured-agent-session-overlay-tab-id'
  for (const index of worktreeIds.keys()) {
    await row(index).click()
    await expect(row(index)).toHaveAttribute('aria-current', 'page')
    await openNewTabMenu(page)
    // Folder workspaces can already have a chat. Wait for the newly opened editor.
    const existing = await page
      .locator(`[${overlay}]`)
      .evaluateAll((nodes, attr) => nodes.map((node) => node.getAttribute(attr)), overlay)
    await page
      .getByRole('menuitem', { name: /^Claude(?:\s|$)/i })
      .first()
      .click()
    const exclude = existing.map((id) => `:not([${overlay}="${id}"])`).join('')
    const opened = page.locator(`[${overlay}]${exclude}:visible`)
    await expect(opened.getByRole('textbox')).toBeVisible()
    tabIds.push(
      z
        .string()
        .min(1)
        .parse(await opened.getAttribute(overlay))
    )
  }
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
  await editor(0).click()
  const remove = split.getByRole('button', { name: 'Remove chat from split view' })
  await remove.nth(1).press('Enter')
  await expect(split).toHaveCount(0)
  await expect(editor(0)).toBeFocused()
  await row(1).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'View chats side by side', exact: true }).click()
  await expect(chats).toHaveCount(2)

  await row(2).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Add chat to split view', exact: true }).click()
  await expect(chats).toHaveCount(3)
  await expect(editor(0)).toHaveText('First workspace draft')
  await expect(editor(1)).toHaveText('Second workspace draft')
  await editor(2).fill('Folder workspace draft')
  // Three equal columns can land on fractional pixels. A click must keep the default sizes.
  await split.getByRole('button', { name: 'Show chats side by side' }).click()
  const firstDivider = split.getByRole('separator', { name: 'Resize chat column 1' })
  const reset = split.getByRole('button', { name: 'Reset chat sizes' })
  await firstDivider.click()
  await expect(reset).toBeDisabled()
  await firstDivider.press('ArrowRight')
  await expect(reset).toBeEnabled()
  await firstDivider.press('ArrowLeft')
  await expect(reset).toBeDisabled()
  const secondDivider = split.getByRole('separator', { name: 'Resize chat column 2' })
  await secondDivider.press('ArrowRight')
  await firstDivider.press('Shift+ArrowRight')
  await firstDivider.dblclick()
  await expect(firstDivider).toHaveAttribute('aria-valuenow', '33')
  await expect(secondDivider).toHaveAttribute('aria-valuenow', '69')
  await secondDivider.press('Enter')
  await expect(reset).toBeDisabled()
  await split.getByRole('button', { name: 'Arrange chats in a grid' }).click()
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

  const column = split.getByRole('separator', { name: 'Resize chat column 1' })
  const divider = split.getByRole('separator', { name: 'Resize chat row 1' })
  const bounds = (index: number) =>
    page
      .locator(`[data-structured-agent-session-overlay-tab-id="${tabIds[index]}"]:visible`)
      .evaluate((node) => {
        const { width, height } = node.getBoundingClientRect()
        return { width, height }
      })
  const initial = await bounds(0)
  const seam = await column.boundingBox()
  if (!seam) {
    throw new Error('Missing chat column divider')
  }
  await page.mouse.move(seam.x + 3, seam.y + seam.height / 4)
  await page.mouse.down()
  await page.mouse.move(seam.x + 83, seam.y + seam.height / 4, { steps: 6 })
  await page.mouse.up()
  await expect.poll(async () => (await bounds(0)).width).toBeCloseTo(initial.width + 80, 0)
  expect((await bounds(2)).width).toBeCloseTo(initial.width + 80, 0)
  await divider.press('Shift+ArrowDown')
  await expect.poll(async () => (await bounds(1)).height).toBeGreaterThan(initial.height + 60)
  await expect(editor(1)).toHaveText('Second workspace draft')
  await page.mouse.move(500, 200)
  await page.screenshot({ path: testInfo.outputPath('resized-chat-grid.png') })
  const resized = await bounds(0)
  const grips = split.getByRole('button', { name: /^Move .*position/ })
  await grips.first().hover()
  await page.mouse.down()
  await page.mouse.move(seam.x + 140, seam.y + 18, { steps: 12 })
  await page.mouse.up()
  await expect.poll(() => bounds(1)).toEqual(resized)
  const layouts = split.getByRole('button', { name: 'Saved layouts' })
  // Move back to the toolbar after the drag sensor suppresses the drop click.
  const bookmark = await layouts.boundingBox()
  if (!bookmark) {
    throw new Error('Missing saved layouts button')
  }
  await page.mouse.move(bookmark.x + bookmark.width / 2, bookmark.y + bookmark.height / 2, {
    steps: 8
  })
  await layouts.click()
  const layoutName = page.getByRole('textbox', { name: 'Layout name' })
  await layoutName.fill('Review')
  await layoutName.press('Enter')
  const apply = page.getByRole('button', { name: 'Apply layout Review' })
  await expect(apply).toBeVisible()
  await page.keyboard.press('Escape')
  await grips.first().press('ArrowRight')
  await expect.poll(() => bounds(0)).toEqual(resized)
  await reset.click()
  await layouts.click()
  await apply.click()
  await expect.poll(() => bounds(1)).toEqual(resized)
  await expect(editor(1)).toHaveText('Second workspace draft')
  await grips.first().press('ArrowRight')
  await expect.poll(() => bounds(0)).toEqual(resized)
  const expand = split.getByRole('button', { name: 'Expand chat', exact: true }).nth(1)
  await expand.click()
  await expect(chats).toHaveCount(1)
  await expect(visibleBadges).toHaveCount(1)
  await expect(row(1)).toHaveAttribute('aria-current', 'page')
  await expect(editor(1)).toHaveText('Second workspace draft')
  await expect(split.getByRole('separator')).toHaveCount(0)
  await expect.poll(async () => (await bounds(1)).width).toBeGreaterThan(resized.width)
  await editor(1).fill('Edited while expanded')
  await page.mouse.move(500, 200)
  await page.screenshot({ path: testInfo.outputPath('expanded-chat.png') })
  await split.getByRole('button', { name: 'Restore split layout' }).click()
  await expect(chats).toHaveCount(4)
  await expect(visibleBadges).toHaveCount(4)
  await expect.poll(() => bounds(0)).toEqual(resized)
  await expect(editor(0)).toHaveText('First workspace draft')
  await expect(editor(1)).toHaveText('Edited while expanded')
  await expect(editor(2)).toHaveText('Folder workspace draft')
  // Stop four pixels short of equal columns. Snapping must leave the row height intact.
  await page.mouse.move(seam.x + 83, seam.y + seam.height / 4)
  await page.mouse.down()
  await page.mouse.move(seam.x + 7, seam.y + seam.height / 4)
  await page.mouse.up()
  await expect.poll(async () => (await bounds(0)).width).toBe(initial.width)
  await expect(reset).toBeEnabled()
  await divider.press('Shift+ArrowUp')
  await expect(reset).toBeDisabled()
  await expect.poll(() => bounds(0)).toEqual(initial)
  await page.mouse.move(seam.x + 3, seam.y + seam.height / 4)
  await page.keyboard.down('Alt')
  await page.mouse.down()
  await page.mouse.move(seam.x + 7, seam.y + seam.height / 4)
  await page.mouse.up()
  await page.keyboard.up('Alt')
  await expect.poll(async () => (await bounds(0)).width).toBeCloseTo(initial.width + 4, 0)
  // A drag along the divider must not preview a snap across it.
  await page.mouse.down()
  await page.mouse.move(seam.x + 7, seam.y + seam.height / 4 + 24)
  await expect(column).toHaveClass(/is-dragging/)
  await expect((await column.boundingBox())?.x).toBeCloseTo(seam.x + 4, 0)
  await page.mouse.up()
  await column.press('Enter')
  await divider.press('ArrowDown')
  await reset.click()
  await expect.poll(() => bounds(0)).toEqual(initial)

  for (const cancel of ['blur', 'Escape', 'expand', 'reset']) {
    if (cancel === 'expand') {
      await expand.focus()
    } else if (cancel === 'reset') {
      await divider.press('ArrowDown')
      await reset.focus()
    }
    await page.mouse.move(seam.x + 3, seam.y + seam.height / 4)
    await page.mouse.down()
    await page.mouse.move(seam.x + 43, seam.y + seam.height / 4, { steps: 3 })
    await expect(column).toHaveClass(/is-dragging/)
    await (cancel === 'blur'
      ? page.evaluate(() => window.dispatchEvent(new Event('blur')))
      : page.keyboard.press(cancel === 'Escape' ? 'Escape' : 'Enter'))
    await page.mouse.up()
    if (cancel === 'expand') {
      await expect(chats).toHaveCount(1)
      await split.getByRole('button', { name: 'Restore split layout' }).press('Enter')
    }
    await expect(column).not.toHaveClass(/is-dragging/)
    await expect.poll(() => bounds(0)).toEqual(initial)
    await expect(column).toHaveAttribute('aria-valuenow', '50')
    await expect(reset).toBeDisabled()
  }

  await editor(2).click()
  await expect(row(2)).toHaveAttribute('aria-current', 'page')
  await page.setViewportSize({ width: 1024, height: 850 })
  await split.getByRole('button', { name: 'Show chats side by side' }).click()
  await secondDivider.press('End')
  const actions = split
    .locator('section')
    .nth(2)
    .getByRole('button', { name: /Chat actions for/ })
  await actions.press('Enter')
  await page.getByRole('menuitem', { name: 'Expand chat' }).press('Enter')
  await expect(split.getByRole('button', { name: 'Restore split layout' })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(actions).toBeFocused()
  await actions.click()
  await page.getByRole('menuitem', { name: 'Remove chat from split view' }).click()
  await page.setViewportSize({ width: 1440, height: 1000 })
  await expect(chats).toHaveCount(3)
  await expect(
    row(2).getByRole('img', { name: 'Chat visible in split view', exact: true })
  ).toHaveCount(0)
  await expect(visibleBadges).toHaveCount(3)
  await expect(row(3)).toHaveAttribute('aria-current', 'page')
  await expect(editor(0)).toHaveText('First workspace draft')
  await expect(editor(1)).toHaveText('Edited while expanded')
  await row(2).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Add chat to split view', exact: true }).click()
  await expect(chats).toHaveCount(4)
  await expect(visibleBadges).toHaveCount(4)
  await expect(editor(2)).toHaveText('Folder workspace draft')
  await editor(2).click()
  await remove.nth(1).press('Enter')
  await expect(chats).toHaveCount(3)
  await expect(
    split.locator('section').nth(1).getByRole('button', { name: 'Expand chat' })
  ).toBeFocused()
  await expect(row(2)).toHaveAttribute('aria-current', 'page')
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

  const fold = page.locator('[data-sidebar-section-fold="bots"]')
  await fold.click({ position: { x: 12, y: 12 } })
  const preview = page.locator('[data-bot-preview-track]')
  await expect(preview.getByRole('button')).toHaveCount(3)
  await page.mouse.move(500, 200)
  const marked = preview.getByRole('button', { name: /Chat visible in split view/ })
  await expect(marked).toHaveCount(2)
  await expect(
    marked.filter({ has: page.locator('[data-workspace-chat-split-visible]') })
  ).toHaveCount(2)
  await expect(
    page.getByRole('button', { name: /Pepper.*Chat visible in split view/ })
  ).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath('folded-bot-split.png') })
  await page.getByRole('button', { name: 'Expand chat', exact: true }).first().click()
  await expect(marked).toHaveCount(1)
  await preview.getByRole('button', { name: /^Edith/ }).click()
  await expect(chats).toHaveCount(1)
  await expect(editor(1)).toHaveText('Edith draft')
  await page.getByRole('button', { name: 'Restore split layout' }).press('Enter')
  await expect(chats).toHaveCount(2)
  await expect(marked).toHaveCount(2)
  await expect(editor(0)).toHaveText('Jesus draft')
  const boundary = page.getByRole('separator', { name: 'Resize chat column 1' })
  await boundary.press('Shift+ArrowLeft')
  await workspaceRow.click()
  await expect(marked).toHaveCount(0)
  await preview.getByRole('button', { name: /^Edith/ }).click()
  await expect(chats).toHaveCount(2)
  await expect(boundary).toHaveAttribute('aria-valuenow', '40')
  await expect(editor(1)).toHaveText('Edith draft')
  if ((await fold.getAttribute('aria-expanded')) === 'false') {
    await fold.click({ position: { x: 12, y: 12 } })
  }

  await botRow('Pepper').click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Add chat to split view', exact: true }).click()
  await expect(chats).toHaveCount(3)
  await expect(visibleBadges).toHaveCount(3)
  await expect(boundary).toHaveAttribute('aria-valuenow', '50')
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
