import { writeFileSync } from 'node:fs'
import path from 'node:path'
import { expect, type Locator, type Page } from '@stablyai/playwright-test'
import { test } from '../desktop/electron-fixtures/orca-app'
import {
  ensureTerminalVisible,
  waitForActiveWorktree,
  waitForSessionReady
} from '../desktop/renderer-probes/store'

// Cold Windows runs can exceed two minutes when seeding Electron and opening mixed tabs.
test.setTimeout(240_000)

async function openWorkspace(page: Page) {
  await page.setViewportSize({ width: 1280, height: 800 })
  await waitForSessionReady(page)
  const worktreeId = await waitForActiveWorktree(page)
  await ensureTerminalVisible(page)
  const groupId = await page.evaluate((id) => {
    const state = window.__store!.getState()
    state.setSidebarOpen(false)
    state.setRightSidebarOpen(false)
    return state.activeGroupIdByWorktree[id]
  }, worktreeId)
  const tabs = page.locator(`[data-tab-group-strip-id="${groupId}"] [data-tab-id]`)
  await expect(tabs).toHaveCount(1)
  return { worktreeId, groupId, tabs }
}

async function addChat(page: Page, workspace: string, groupId: string) {
  return page.evaluate(
    async ({ workspace, groupId }) => {
      const tabId = crypto.randomUUID()
      await window.api.runtime.call({
        method: 'layout.apply',
        params: {
          command: {
            type: 'openAgentSessionTab',
            workspace,
            groupId,
            tabId,
            sessionId: crypto.randomUUID(),
            agent: 'codex'
          }
        }
      })
      return tabId
    },
    { workspace, groupId }
  )
}

async function addBrowser(page: Page, worktreeId: string, groupId: string) {
  return page.evaluate(
    ({ worktreeId, groupId }) =>
      window.__store!.getState().createBrowserTab(worktreeId, 'about:blank', {
        targetGroupId: groupId,
        activate: false
      }).id,
    { worktreeId, groupId }
  )
}

async function expectTabs(tabs: Locator, ids: string[]) {
  await expect
    .poll(() => tabs.evaluateAll((rows) => rows.map((row) => row.getAttribute('data-tab-id'))))
    .toEqual(ids)
}

async function contextMenu(tab: Locator) {
  await tab.click({ button: 'right' })
  const trigger = tab.page().getByRole('menuitem', { name: 'Close Multiple', exact: true })
  await expect(trigger).toBeVisible()
  await expect(tab.page().getByRole('menuitem', { name: /^Close others$/i })).toHaveCount(0)
  return trigger
}

async function hoverMenu(
  tab: Locator,
  enabled: [left: boolean, right: boolean, others: boolean],
  target: 'left' | 'right' | 'others' = 'others'
) {
  const page = tab.page()
  const trigger = await contextMenu(tab)
  await trigger.hover()
  const menu = page.locator('[data-slot="context-menu-sub-content"]')
  const items = menu.getByRole('menuitem')
  await expect(items).toHaveText(['Close Tabs to Left', 'Close Tabs to Right', 'Close Other Tabs'])
  await expect(menu).toBeInViewport({ ratio: 1 })
  for (const [index, available] of enabled.entries()) {
    await expect(items.nth(index)).toBeInViewport({ ratio: 1 })
    await expect(items.nth(index)).toBeEnabled({ enabled: available })
  }
  const action = items.nth({ left: 0, right: 1, others: 2 }[target])
  const box = (await action.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 8 })
  await expect(menu).toBeVisible()
  return action
}

async function confirm(page: Page, title: string, accept = true) {
  await expect(page.getByText(title, { exact: true })).toBeVisible()
  await page.getByRole('button', { name: accept ? 'Close tabs' : 'Cancel', exact: true }).click()
  await expect(page.getByText(title, { exact: true })).toBeHidden()
}

test('Close Multiple follows the clicked tab across a mixed strip @golden', async ({
  orcaPage: page
}) => {
  const { worktreeId, groupId, tabs } = await openWorkspace(page)
  const terminal = (await tabs.first().getAttribute('data-tab-id'))!
  await hoverMenu(tabs.first(), [false, false, false])
  await page.keyboard.press('Escape')

  const chat = await addChat(page, worktreeId, groupId)
  await expectTabs(tabs, [terminal, chat])
  const browser = await addBrowser(page, worktreeId, groupId)
  await expectTabs(tabs, [terminal, chat, browser])
  await hoverMenu(tabs.first(), [false, true, true])
  await page.keyboard.press('Escape')
  await page.setViewportSize({ width: 600, height: 480 })
  await hoverMenu(tabs.last(), [true, false, true])
  await page.keyboard.press('Escape')
  const trigger = await contextMenu(tabs.last())
  await page.keyboard.press('End')
  await expect(trigger).toBeFocused()
  await page.keyboard.press('ArrowRight')
  const left = page.getByRole('menuitem', { name: 'Close Tabs to Left' })
  await expect(left).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(page.getByRole('menuitem', { name: 'Close Other Tabs' })).toBeFocused()
  await page.keyboard.press('ArrowLeft')
  await expect(trigger).toBeFocused()
  await page.keyboard.press('ArrowRight')
  await expect(left).toBeFocused()
  await page.keyboard.press('Enter')
  await confirm(page, 'Close tabs to the left?', false)
  await expectTabs(tabs, [terminal, chat, browser])

  await expect(tabs.nth(1)).toHaveAttribute('data-active', 'false')
  const closeLeft = await hoverMenu(tabs.nth(1), [true, true, true], 'left')
  await closeLeft.click()
  await confirm(page, 'Close tabs to the left?')
  await expectTabs(tabs, [chat, browser])
  const right = await hoverMenu(tabs.first(), [false, true, true], 'right')
  await right.click()
  await confirm(page, 'Close tabs to the right?')
  await expectTabs(tabs, [chat])
  await hoverMenu(tabs.first(), [false, false, false])
})

test('Close Other Tabs keeps an inactive browser between a terminal and a native chat @golden', async ({
  orcaPage: page
}) => {
  const { worktreeId, groupId, tabs } = await openWorkspace(page)
  const terminal = (await tabs.first().getAttribute('data-tab-id'))!
  const browser = await addBrowser(page, worktreeId, groupId)
  const chat = await addChat(page, worktreeId, groupId)
  await expectTabs(tabs, [terminal, browser, chat])
  await expect(tabs.nth(1)).toHaveAttribute('data-active', 'false')
  await page.setViewportSize({ width: 480, height: 360 })
  const closeOthers = await hoverMenu(tabs.nth(1), [true, true, true])
  await closeOthers.click()
  await confirm(page, 'Close other tabs?')
  await expectTabs(tabs, [browser])
})

test('Close Other Tabs protects pins, other groups and unsaved edits @golden', async ({
  orcaPage: page,
  seededRepoPath
}) => {
  const { worktreeId, groupId, tabs } = await openWorkspace(page)
  const pinned = (await tabs.first().getAttribute('data-tab-id'))!
  await tabs.first().click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Pin Tab', exact: true }).click()
  await expect(tabs.first()).toHaveAttribute('data-pinned', 'true')
  const chat = await addChat(page, worktreeId, groupId)
  const split = await page.evaluate(
    ({ worktreeId, groupId }) => {
      const state = window.__store!.getState()
      const split = state.createEmptySplitGroup(worktreeId, groupId, 'right')!
      state.createTab(worktreeId, split, undefined, { activate: true })
      state.focusGroup(worktreeId, groupId)
      return split
    },
    { worktreeId, groupId }
  )
  const otherPane = page.locator(`[data-tab-group-strip-id="${split}"] [data-tab-id]`)
  await expect(otherPane).toHaveCount(1)
  const untouched = (await otherPane.first().getAttribute('data-tab-id'))!
  await expectTabs(tabs, [pinned, chat])
  await hoverMenu(tabs.last(), [false, false, false])
  await page.keyboard.press('Escape')
  await page.evaluate(
    async ({ worktreeId, groupId, filePath }) => {
      const state = window.__store!.getState()
      const id = await state.openFile(
        {
          worktreeId,
          filePath,
          relativePath: 'README.md',
          language: 'markdown',
          mode: 'edit'
        },
        { targetGroupId: groupId }
      )
      if (!id) {
        throw new Error('Could not open fixture')
      }
    },
    { worktreeId, groupId, filePath: path.join(seededRepoPath, 'README.md') }
  )
  await expect(tabs).toHaveCount(3)
  const document = page.locator('.rich-markdown-editor')
  await expect(document).toContainText('Orca E2E Test Repo', { timeout: 25000 })
  await document.click()
  await page.keyboard.press('ControlOrMeta+End')
  await page.keyboard.insertText('Unsaved test edit')
  await expect(document).toContainText('Unsaved test edit')
  const closeLeft = await hoverMenu(tabs.last(), [true, false, true], 'left')
  await closeLeft.click()
  await confirm(page, 'Close tabs to the left?', false)
  await expect(document).toContainText('Unsaved test edit')
  const extra = await page.evaluate(
    ({ worktreeId, groupId }) => {
      const state = window.__store!.getState()
      return state.createTab(worktreeId, groupId, undefined, { activate: true }).id
    },
    { worktreeId, groupId }
  )
  await expect(tabs).toHaveCount(4)
  const editor = (await tabs.nth(2).getAttribute('data-tab-id'))!
  await expectTabs(tabs, [pinned, chat, editor, extra])
  const closeOthers = await hoverMenu(tabs.nth(1), [false, true, true])
  await closeOthers.click()
  await confirm(page, 'Close other tabs?')
  await expect(page.getByText('Unsaved Changes', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expectTabs(tabs, [pinned, chat, editor])
  const again = await hoverMenu(tabs.nth(1), [false, true, true])
  await again.click()
  await confirm(page, 'Close other tabs?')
  await page.getByRole('button', { name: "Don't Save" }).click()
  await expectTabs(tabs, [pinned, chat])
  await expectTabs(otherPane, [untouched])
})

test('Reopening tabs closed to the right restores their strip order @golden', async ({
  orcaPage: page,
  seededRepoPath
}) => {
  const { worktreeId, groupId, tabs } = await openWorkspace(page)
  const files = ['a.ts', 'b.ts', 'c.ts', 'd.ts']
  for (const [index, relativePath] of files.entries()) {
    const filePath = path.join(seededRepoPath, relativePath)
    writeFileSync(filePath, 'export {}\n')
    await page.evaluate(
      async ({ worktreeId, groupId, filePath, relativePath }) => {
        await window
          .__store!.getState()
          .openFile(
            { worktreeId, filePath, relativePath, language: 'typescript', mode: 'edit' },
            { targetGroupId: groupId }
          )
      },
      { worktreeId, groupId, filePath, relativePath }
    )
    await expect(tabs).toHaveCount(index + 2)
  }
  await expect(tabs).toContainText(files)
  const right = await hoverMenu(tabs.nth(1), [true, true, true], 'right')
  await right.click()
  await confirm(page, 'Close tabs to the right?')
  await expect(tabs).toHaveCount(2)
  for (const count of [3, 4, 5]) {
    await page.keyboard.press('ControlOrMeta+Shift+t')
    await expect(tabs).toHaveCount(count)
  }
  await expect(tabs).toContainText(files)
})
