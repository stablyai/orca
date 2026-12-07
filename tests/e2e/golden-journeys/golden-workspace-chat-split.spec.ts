import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, type Page } from '@stablyai/playwright-test'
import { z } from 'zod'
import { structuredAgentSessionCreateParams } from '../../../src/shared/agent-session/lifecycle/operations/structured-agent-session-create'
import { test } from '../desktop/electron-fixtures/orca-app'
import { waitForSessionReady } from '../desktop/renderer-probes/store'
import { dismissSetupScriptPrompts } from '../workspaces/sidebar/sidebar-setup-prompt'
import { configureGoldenStubAgent, getGoldenStubAgentLaunchEnv } from './golden-stub-agent'

test.use({ launchEnv: getGoldenStubAgentLaunchEnv() })

async function createChat(page: Page, worktreeId: string): Promise<string> {
  // Blank sessions exercise real chat ownership without starting a provider or sending a prompt.
  const params = structuredAgentSessionCreateParams({
    sessionId: randomUUID(),
    worktree: `id:${worktreeId}`,
    agent: 'claude',
    randomUuid: randomUUID
  })
  const reply = await page.evaluate(
    (params) => window.api.runtime.call({ method: 'agentSession.create', params }),
    params
  )
  if (!reply.ok) {
    throw new Error(`Could not create a chat: ${JSON.stringify(reply)}`)
  }
  return z
    .object({ ok: z.literal(true), value: z.object({ tabId: z.string() }) })
    .parse(reply.result).value.tabId
}

test('adds workspace chats to a grid without replacing drafts, then removes a view @golden', async ({
  orcaPage: page,
  registerPostElectronShutdownCleanup
}) => {
  await page.setViewportSize({ width: 1440, height: 1000 })
  await waitForSessionReady(page)
  await dismissSetupScriptPrompts(page)
  await configureGoldenStubAgent(page, { agent: 'claude' })
  await page.evaluate(() => window.__store!.getState().updateSettings({ uiLanguage: 'en' }))
  const worktreeIds = await page.evaluate(() =>
    Object.values(window.__store!.getState().worktreesByRepo)
      .flat()
      .slice(0, 2)
      .map((worktree) => worktree.id)
  )
  expect(worktreeIds).toHaveLength(2)
  const folderRoot = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'orca-chat-split-')))
  registerPostElectronShutdownCleanup(async () => {
    rmSync(folderRoot, { recursive: true, force: true })
  })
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
  const tabIds: string[] = []
  for (const worktreeId of worktreeIds) {
    const tabId = await createChat(page, worktreeId)
    tabIds.push(tabId)
    await page.locator(`[role="option"][data-worktree-id="${worktreeId}"]`).click()
    await page.locator(`[data-tab-id="${tabId}"]:visible`).click()
  }
  const chats = page.locator('[data-native-chat-root="true"]:visible')
  const editor = (index: number) =>
    page
      .locator(`[data-structured-agent-session-overlay-tab-id="${tabIds[index]}"]:visible`)
      .getByRole('textbox')
  const split = page.locator('[data-workspace-chat-split]')
  await row(0).click()
  await row(1).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'View chats side by side', exact: true }).click()
  await expect(chats).toHaveCount(2)
  await editor(0).fill('First workspace draft')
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
  expect(new Set(boxes.map(([x]) => x)).size).toBe(2)
  expect(new Set(boxes.map(([, y]) => y)).size).toBe(2)

  await editor(2).click()
  await expect(row(2)).toHaveAttribute('aria-current', 'page')
  await split
    .locator('section')
    .nth(2)
    .getByRole('button', { name: 'Remove chat from split view', exact: true })
    .click()
  await expect(chats).toHaveCount(3)
  await expect(row(3)).toHaveAttribute('aria-current', 'page')
  await expect(editor(0)).toHaveText('First workspace draft')
  await expect(editor(1)).toHaveText('Second workspace draft')
  await row(2).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Add chat to split view', exact: true }).click()
  await expect(chats).toHaveCount(4)
  await expect(editor(2)).toHaveText('Folder workspace draft')
})
