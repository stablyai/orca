import { expect, type Page } from '@stablyai/playwright-test'
import { test } from '../desktop/electron-fixtures/orca-app'
import { waitForSessionReady } from '../desktop/renderer-probes/store'
import { openNewTabMenu } from '../terminal/layout/terminal-tab-menu'
import { dismissSetupScriptPrompts } from '../workspaces/sidebar/sidebar-setup-prompt'
import { installClaudeStubForGolden } from './multi-window/multi-window-bot-golden-setup'
import { getGoldenStubAgentLaunchEnv } from './golden-stub-agent'
import { claimNewWindow, waitForTabWindowPage } from './multi-window/multi-window-golden-steps'
import { assertNothingShownTwice } from './multi-window/multi-window-golden-assertions'

test.use({ launchEnv: getGoldenStubAgentLaunchEnv() })

function activeChat(page: Page, workspaceKey: string) {
  return page.evaluate((id) => {
    const state = window.__store!.getState()
    const active = state.groupsByWorktree[id]?.find(
      (group) => group.id === state.activeGroupIdByWorktree[id]
    )?.activeTabId
    const tab = state.unifiedTabsByWorktree[id]?.find((entry) => entry.id === active)
    if (!tab || tab.contentType !== 'agent-session') {
      return null
    }
    return { tabId: tab.id, sessionId: tab.entityId }
  }, workspaceKey)
}

function chat(page: Page, tab: string) {
  return page.locator(`[data-structured-agent-session-overlay-tab-id="${tab}"]:visible`)
}

function badges(page: Page) {
  return page.getByRole('img', { name: 'Chat visible in split view', exact: true })
}

for (const kind of ['workspace', 'tab'] as const) {
  test(`@golden moves a split chat by ${kind} and restores the same session and drafts`, async ({
    electronApp,
    orcaPage: page
  }, testInfo) => {
    await page.setViewportSize({ width: 1440, height: 1000 })
    await waitForSessionReady(page)
    await dismissSetupScriptPrompts(page)
    const stub = installClaudeStubForGolden(testInfo.outputPath('agent'))
    await page.evaluate(
      (wrapperPath) =>
        window.__store!.getState().updateSettings({
          uiLanguage: 'en',
          sidebarSectionsIntro: 'dismissed',
          agentCliUpdateMode: 'off',
          nativeChatProviders: { claude: true },
          defaultTuiAgent: 'claude',
          claudeCodeThemeSyncOffer: 'settled',
          agentCmdOverrides: { claude: wrapperPath }
        }),
      stub.wrapperPath
    )
    const ids = await page.evaluate(() =>
      Object.values(window.__store!.getState().worktreesByRepo)
        .flat()
        .slice(0, 2)
        .map((wt) => wt.id)
    )
    expect(ids).toHaveLength(2)
    const row = (id: string) => page.locator(`[role="option"][data-worktree-id="${id}"]`)
    const [left, right] = [ids[0]!, ids[1]!]
    async function openChat(id: string) {
      await row(id).click()
      await expect(row(id)).toHaveAttribute('aria-current', 'page')
      await openNewTabMenu(page)
      await page
        .getByRole('menuitem', { name: /^Claude(?:\s|$)/i })
        .first()
        .click()
      await expect.poll(async () => (await activeChat(page, id))?.sessionId).toBeTruthy()
      const tab = (await activeChat(page, id))!
      await expect(chat(page, tab.tabId).getByRole('textbox')).toBeVisible()
      return tab
    }
    const first = await openChat(left)
    const second = await openChat(right)
    const leftEditor = chat(page, first.tabId).getByRole('textbox')
    const mainChat = chat(page, second.tabId)
    const split = page.locator('[data-workspace-chat-split]')
    await mainChat.getByRole('textbox').fill('before moving')
    await mainChat.getByRole('button', { name: 'Send', exact: true }).click()
    await expect(mainChat.getByText('Stub reply.')).toBeVisible({ timeout: 30000 })
    await row(left).click()
    await leftEditor.fill('left draft')
    await row(right).click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'View chats side by side', exact: true }).click()
    await expect(badges(page)).toHaveCount(2)
    await mainChat.getByRole('textbox').fill('right draft')
    await leftEditor.click()
    const windowKey = await claimNewWindow(
      page,
      kind === 'workspace'
        ? { kind, hostId: 'local', workspaceKey: right }
        : { kind, hostId: 'local', workspaceKey: right, tabId: second.tabId }
    )
    const other = await waitForTabWindowPage(electronApp, windowKey)
    const moved = chat(other, second.tabId)
    await expect(split).toHaveCount(0)
    await expect(badges(page)).toHaveCount(0)
    await expect(other.locator('[data-workspace-chat-split]')).toHaveCount(0)
    await expect(badges(other)).toHaveCount(0)
    await expect(mainChat).toHaveCount(0)
    await expect(leftEditor).toHaveText('left draft')
    await expect(moved.getByRole('textbox')).toHaveText('right draft', { timeout: 15000 })
    await expect(moved.getByText('Stub reply.')).toBeVisible()
    expect(await activeChat(other, right)).toEqual(second)
    await assertNothingShownTwice(electronApp, 2, 'chat in second window')
    await moved.getByRole('textbox').fill('edited in pop-out')
    await other.getByTestId('titlebar-move-back').click()
    await assertNothingShownTwice(electronApp, 1, 'chat back in main')
    await expect(split).toBeVisible({ timeout: 15000 })
    await expect(badges(page)).toHaveCount(2)
    await expect(leftEditor).toHaveText('left draft')
    await expect(mainChat.getByRole('textbox')).toHaveText('edited in pop-out')
    await expect(mainChat.getByText('Stub reply.')).toBeVisible()
    expect(await activeChat(page, right)).toEqual(second)
    await mainChat.getByRole('textbox').click()
    await mainChat.getByRole('button', { name: 'Send', exact: true }).click()
    await expect(mainChat.getByText('Stub reply.')).toHaveCount(2, { timeout: 30000 })
    expect(await activeChat(page, right)).toEqual(second)
    await expect(leftEditor).toHaveText('left draft')
  })
}
