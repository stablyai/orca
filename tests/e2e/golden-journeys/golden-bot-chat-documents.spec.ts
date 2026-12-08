import { randomUUID } from 'node:crypto'
import { mkdir, readFile, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, test, type Page } from '@stablyai/playwright-test'
import { createRestartSession } from '../desktop/electron-fixtures/orca-restart'
import { getE2ECompletedOnboardingProfile } from '../desktop/electron-fixtures/e2e-completed-onboarding-profile'
import { waitForSessionReady } from '../desktop/renderer-probes/store'

const BOT = 'Chat Documents Fixture'
const HOME_NOTE = 'Meeting Note · 본문.md'
const RESULTS = '결과물.md'
const BROWSER_ID = 'b9ace48d-02e1-4d70-9dfb-0637d8361beb'

function strip(page: Page, groupId: string) {
  return page.locator(`[data-tab-group-strip-id="${groupId}"]`)
}

function body(page: Page, groupId: string) {
  return page.locator(`[data-tab-group-body-id="${groupId}"]`)
}

async function createFixtureBot(page: Page, name: string) {
  return page.evaluate(async (name) => {
    const reply = await window.api.runtime.call({
      method: 'bots.create',
      params: { name, agent: 'codex', takingOver: true }
    })
    if (!reply.ok) {
      throw new Error(reply.error.message)
    }
    const result = reply.result
    const bot = result && typeof result === 'object' && 'bot' in result ? result.bot : null
    if (
      !bot ||
      typeof bot !== 'object' ||
      !('id' in bot) ||
      typeof bot.id !== 'string' ||
      !('folder' in bot) ||
      typeof bot.folder !== 'string' ||
      !('folderWorkspaceId' in bot) ||
      typeof bot.folderWorkspaceId !== 'string'
    ) {
      throw new Error('The fixture bot could not be read')
    }
    return { id: bot.id, folder: bot.folder, folderWorkspaceId: bot.folderWorkspaceId }
  }, name)
}

async function openFixtureHome(page: Page, botId: string): Promise<string> {
  return page.evaluate(async (botId) => {
    const reply = await window.api.runtime.call({
      method: 'bots.chat.open',
      params: { botId }
    })
    const result = reply.ok ? reply.result : null
    if (
      !result ||
      typeof result !== 'object' ||
      !('sessionId' in result) ||
      typeof result.sessionId !== 'string'
    ) {
      throw new Error(reply.ok ? 'Missing fixture home ID' : reply.error.message)
    }
    return result.sessionId
  }, botId)
}

// oxlint-disable-next-line no-empty-pattern -- Playwright requires a destructured fixture argument.
test('per-chat notes and cumulative bot results have independent tab lifetimes @golden', async ({}, testInfo) => {
  // Why: the journey launches Electron twice and exercises the persisted layout after restart.
  test.setTimeout(120_000)
  const session = createRestartSession(testInfo)
  const profile = getE2ECompletedOnboardingProfile()
  await writeFile(
    join(session.userDataDir, 'orca-data.json'),
    JSON.stringify({
      ...profile,
      settings: {
        ...profile.settings,
        uiLanguage: 'en',
        telemetry: { ...profile.settings.telemetry, optedIn: false }
      }
    })
  )
  let app
  try {
    const launched = await session.launch()
    app = launched.app
    const page = launched.page
    await page.setViewportSize({ width: 1440, height: 900 })
    await waitForSessionReady(page)
    const bot = await createFixtureBot(page, BOT)
    const workspaceId = `folder:${bot.folderWorkspaceId}`
    const botHome = join(session.userDataDir, 'bots', bot.folder)
    const source = join(session.userDataDir, 'note-sources')
    await mkdir(source)
    const initialHome = await openFixtureHome(page, bot.id)
    const original = `---\nhome_chat_id: "${initialHome}"\nfixture_secret: not-rendered\n---\n# Home fixture note\n`
    const archived = join(botHome, '대화 기록', 'archived-fixture')
    await mkdir(archived, { recursive: true })
    const legacyList = join(archived, RESULTS)
    const legacyText =
      '# Archived results\n\n- [Archived memo](archive.md)\n- [Duplicate memo](../../home.md)\n'
    await writeFile(legacyList, legacyText)
    await utimes(legacyList, 1000, 1000)
    await writeFile(join(archived, 'archive.md'), '# Archived deliverable\n')
    await Promise.all([
      writeFile(
        join(botHome, 'chat-documents.json'),
        JSON.stringify({
          version: 1,
          sourceDirectory: source,
          trailingBrowserTabId: BROWSER_ID
        })
      ),
      writeFile(join(source, 'Meeting Note.md'), original),
      writeFile(join(botHome, HOME_NOTE), '# Home fixture note\n'),
      writeFile(join(botHome, RESULTS), '# Home fixture results\n\n- [Home memo](home.md)\n'),
      writeFile(join(botHome, 'home.md'), '# Home deliverable\n')
    ])

    await page.getByText(BOT, { exact: true }).first().click()
    await expect(page.getByRole('heading', { name: 'Home fixture note' })).toBeVisible()
    const placement = await page.evaluate(
      ({ workspaceId, browserId }) => {
        const state = window.__store!.getState()
        const groups = state.groupsByWorktree[workspaceId]
        const tabs = state.unifiedTabsByWorktree[workspaceId]
        const home = tabs.find((tab) => tab.contentType === 'agent-session')!
        const right = groups.find((group) => group.id !== home.groupId)!
        const browser = state.createBrowserTab(workspaceId, 'about:blank', {
          targetGroupId: right.id,
          browserPageId: browserId,
          namedByPage: true,
          activate: false
        })
        const anchor = window
          .__store!.getState()
          .unifiedTabsByWorktree[workspaceId].find(
            (tab) => tab.contentType === 'browser' && tab.entityId === browser.id
          )!
        const terminal = state.createTab(workspaceId, right.id, undefined, {
          activate: false,
          pendingActivationSpawn: true
        })
        const terminalView = window
          .__store!.getState()
          .unifiedTabsByWorktree[workspaceId].find(
            (tab) => tab.contentType === 'terminal' && tab.entityId === terminal.id
          )!
        state.setTabLabel(terminalView.id, 'AIGIT fixture terminal')
        return {
          left: home.groupId,
          right: right.id,
          home: home.id,
          anchor: anchor.id,
          terminal: terminalView.id
        }
      },
      { workspaceId, browserId: BROWSER_ID }
    )
    const rightStrip = strip(page, placement.right)
    const leftStrip = strip(page, placement.left)
    const rightBody = body(page, placement.right)
    const homeTab = leftStrip.locator(`[data-tab-id="${placement.home}"]`)
    const noteTab = rightStrip.locator('[data-tab-id]').filter({ hasText: HOME_NOTE })
    const resultsTab = rightStrip.locator('[data-tab-id]').filter({ hasText: RESULTS })
    const anchorLast = async () => {
      await expect(rightStrip.locator('[data-tab-id]').last()).toHaveAttribute(
        'data-tab-id',
        placement.anchor
      )
    }
    await expect(rightStrip.locator(`[data-tab-id="${placement.terminal}"]`)).toHaveCount(1)
    await expect(homeTab).toHaveAttribute('data-active', 'true')
    await expect(resultsTab).toHaveCount(1)
    await expect(rightBody.getByText('fixture_secret', { exact: false })).toHaveCount(0)
    await anchorLast()

    await leftStrip.getByRole('button', { name: 'New tab', exact: true }).click()
    await page.getByRole('menuitem', { name: /New chat with .* · Codex/u }).click()
    await expect(
      leftStrip.locator('[data-testid="sortable-tab"][data-active="true"]:not([data-bot-home])')
    ).toHaveCount(1)
    const side = await page.evaluate(
      ({ workspaceId, groupId }) => {
        const state = window.__store!.getState()
        const group = state.groupsByWorktree[workspaceId].find((entry) => entry.id === groupId)!
        const tab = state.unifiedTabsByWorktree[workspaceId].find(
          (entry) => entry.id === group.activeTabId
        )!
        return { id: tab.id, sessionId: tab.entityId }
      },
      { workspaceId, groupId: placement.left }
    )

    const sideHome = join(botHome, '대화 기록', side.sessionId)
    const sideSource = join(source, '대화 기록', side.sessionId, 'Meeting Note.md')
    await expect
      .poll(() => readFile(sideSource, 'utf8').catch(() => ''))
      .toBe(`---\nchat_id: "${side.sessionId}"\n---\n`)
    await expect(noteTab).toHaveCount(2)
    await expect(resultsTab).toHaveCount(1)
    await expect(rightBody.getByRole('heading', { name: 'Home fixture note' })).toHaveCount(0)
    await expect.poll(() => readFile(join(sideHome, HOME_NOTE), 'utf8').catch(() => null)).toBe('')

    await resultsTab.click()
    await expect(rightBody.getByRole('link', { name: 'Archived memo' })).toBeVisible()
    await expect(rightBody.getByRole('link', { name: 'Duplicate memo' })).toHaveCount(0)
    await resultsTab.getByRole('button', { name: 'Close tab', exact: true }).click()
    const sideTab = leftStrip.locator(`[data-tab-id="${side.id}"]`)
    await homeTab.click()
    await expect(resultsTab).toHaveCount(0)
    await sideTab.click()
    await expect(resultsTab).toHaveCount(0)

    const reportPath = join(source, 'Side result report.md')
    await writeFile(reportPath, '# First side deliverable\n')
    const sideList = join(sideHome, RESULTS)
    const sideResults = `# Side fixture results\n\n- [Read report](<${reportPath.replaceAll('\\', '/')}>)\n`
    await writeFile(sideList, sideResults)
    await expect(resultsTab).toHaveCount(1)
    await expect(rightBody.getByRole('link', { name: 'Read report' })).toBeVisible()
    await expect(rightBody.getByRole('link').first()).toHaveText('Read report')
    const reopenedTabId = await resultsTab.getAttribute('data-tab-id')
    expect(reopenedTabId).toBeTruthy()
    await rightBody.getByRole('link', { name: 'Read report' }).click()
    await expect(rightBody.getByRole('heading', { name: 'First side deliverable' })).toBeVisible()
    await anchorLast()
    await sideTab.click()
    await expect(rightBody.getByRole('heading', { name: 'First side deliverable' })).toHaveCount(0)
    await homeTab.click()
    await expect(rightBody.getByRole('heading', { name: 'Home fixture note' })).toBeVisible()
    await expect(resultsTab).toHaveAttribute('data-tab-id', reopenedTabId!)
    await resultsTab.click()
    await rightBody.getByRole('link', { name: 'Home memo' }).click()
    await expect(rightBody.getByRole('heading', { name: 'Home deliverable' })).toBeVisible()
    await homeTab.click()
    await expect(rightBody.getByRole('heading', { name: 'Home fixture note' })).toBeVisible()

    await sideTab.click()
    await sideTab.getByRole('button', { name: /Close tab/u }).click()
    await expect(sideTab).toHaveCount(0)
    await expect(noteTab).toHaveCount(1)
    await expect(resultsTab).toHaveAttribute('data-tab-id', reopenedTabId!)
    expect(await readFile(legacyList, 'utf8')).toBe(legacyText)
    expect(await readFile(sideList, 'utf8')).toBe(sideResults)

    await page.evaluate(
      ({ workspaceId, right, anchor, pageId }) => {
        const state = window.__store!.getState()
        state.createBrowserTab(workspaceId, 'about:blank', {
          targetGroupId: right,
          browserPageId: pageId,
          namedByPage: true,
          activate: false
        })
        const order = window
          .__store!.getState()
          .groupsByWorktree[workspaceId].find((group) => group.id === right)!.tabOrder
        state.reorderUnifiedTabs(right, [anchor, ...order.filter((id) => id !== anchor)])
      },
      { workspaceId, ...placement, pageId: randomUUID() }
    )
    await anchorLast()
    await homeTab.click()
    await expect(rightBody.getByRole('heading', { name: 'Home fixture note' })).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath('bot-chat-documents-before-restart.png') })

    await session.close(app)
    app = undefined
    const restored = await session.launch()
    app = restored.app
    await restored.page.setViewportSize({ width: 1440, height: 900 })
    await expect(
      body(restored.page, placement.right).getByRole('heading', { name: 'Home fixture note' })
    ).toBeVisible()
    await expect(
      strip(restored.page, placement.right).locator('[data-tab-id]').last()
    ).toHaveAttribute('data-tab-id', placement.anchor)
    await expect(
      strip(restored.page, placement.right).locator(`[data-tab-id="${placement.terminal}"]`)
    ).toHaveCount(1)
    await expect(
      strip(restored.page, placement.right).locator('[data-tab-id]').filter({ hasText: HOME_NOTE })
    ).toHaveCount(1)
    expect(await readFile(join(source, 'Meeting Note.md'), 'utf8')).toBe(original)
    await restored.page.screenshot({ path: testInfo.outputPath('bot-chat-documents-restored.png') })

    const restoredLeft = strip(restored.page, placement.left)
    await restoredLeft.getByRole('button', { name: 'New tab', exact: true }).click()
    await restored.page.getByRole('menuitem', { name: /New Home Chat/u }).click()
    await restored.page.getByRole('button', { name: 'New Home Chat', exact: true }).click()
    const restoredRight = strip(restored.page, placement.right)
    const newHome = restored.page
      .locator(`[data-tab-group-strip-id]:not([data-tab-group-strip-id="${placement.right}"])`)
      .locator('[data-bot-home][data-active="true"]')
    await expect(restored.page.locator(`[data-tab-id="${placement.home}"]`)).toHaveCount(0)
    await expect(newHome).toHaveCount(1)
    const newHomeId = await newHome.getAttribute('data-tab-id')
    const replacement = await restored.page.evaluate(
      ({ workspaceId, tabId }) =>
        window
          .__store!.getState()
          .unifiedTabsByWorktree[workspaceId].find((tab) => tab.id === tabId)!.entityId,
      { workspaceId, tabId: newHomeId }
    )
    expect(replacement).not.toBe(initialHome)
    const newHomeNote = join(source, '대화 기록', replacement, 'Meeting Note.md')
    await expect
      .poll(() => readFile(newHomeNote, 'utf8').catch(() => ''))
      .toBe(`---\nhome_chat_id: "${replacement}"\n---\n`)
    await expect(
      body(restored.page, placement.right).getByRole('heading', { name: 'Home fixture note' })
    ).toHaveCount(0)
    await expect(
      restoredRight.locator('[data-tab-id]').filter({ hasText: RESULTS })
    ).toHaveAttribute('data-tab-id', reopenedTabId!)
    await expect(restoredRight.locator(`[data-tab-id="${placement.terminal}"]`)).toHaveCount(1)
    await expect(restoredRight.locator('[data-tab-id]').last()).toHaveAttribute(
      'data-tab-id',
      placement.anchor
    )
    expect(await readFile(join(source, 'Meeting Note.md'), 'utf8')).toBe(original)

    const restoredResults = restoredRight.locator('[data-tab-id]').filter({ hasText: RESULTS })
    await restoredResults.click()
    await restoredResults.getByRole('button', { name: 'Close tab', exact: true }).click()
    await expect(restoredResults).toHaveCount(0)
    const other = await createFixtureBot(restored.page, 'Independent Bot Fixture')
    await restored.page.getByText('Independent Bot Fixture', { exact: true }).first().click()
    await expect(restored.page.locator('[data-bot-home]')).toHaveCount(1)
    await expect(restored.page.locator('[data-tab-id]').filter({ hasText: HOME_NOTE })).toHaveCount(
      0
    )
    await expect(restored.page.locator('[data-tab-id]').filter({ hasText: RESULTS })).toHaveCount(0)
    await expect
      .poll(() =>
        readFile(join(session.userDataDir, 'bots', other.folder, HOME_NOTE), 'utf8').then(
          () => true,
          () => false
        )
      )
      .toBe(false)
    await restored.page.getByText(BOT, { exact: true }).first().click()
    await expect(restoredResults).toHaveCount(1)
    await expect(restoredRight.locator('[data-tab-id]').last()).toHaveAttribute(
      'data-tab-id',
      placement.anchor
    )
  } finally {
    await session.dispose(app)
  }
})
