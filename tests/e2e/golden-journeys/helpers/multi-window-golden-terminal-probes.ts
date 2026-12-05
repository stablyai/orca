import { expect, type Page } from '@stablyai/playwright-test'
import { waitForActivePanePtyId } from '../../terminal/input/terminal'
import { splitMarkerEchoCommand } from '../../terminal/input/terminal-marker-echo-command'
import {
  execInTerminal,
  waitForActiveTerminalManager,
  waitForTerminalOutput
} from '../../terminal/layout/terminal-pane-operations'
import { waitForPtyShellEcho } from '../../terminal/lifecycle/terminal-pty-readiness'
import { activateTerminalTabInWorkspace } from './multi-window-pane-move-probes'

export async function ensureTerminalAndTypeMarker(
  page: Page,
  worktreeId: string,
  prefix: string,
  suffix: string
): Promise<{ tabId: string; ptyId: string }> {
  const tabId = await page.evaluate((id) => {
    const store = window.__store!.getState()
    store.setActiveView('terminal')
    store.setActiveWorktree(id)
    const tabs = store.tabsByWorktree[id] ?? []
    if (tabs.length === 0) {
      const created = store.createTab(id)
      store.setActiveTab(created.id)
      return created.id
    }
    const targetId = store.activeTabId ?? tabs[0]!.id
    store.setActiveTab(targetId)
    return targetId
  }, worktreeId)

  await waitForActiveTerminalManager(page, 30_000)
  const ptyId = await waitForActivePanePtyId(page, 30_000)
  await waitForPtyShellEcho(page, ptyId, 20_000)
  await execInTerminal(page, ptyId, splitMarkerEchoCommand(prefix, suffix))
  await waitForTerminalOutput(page, `${prefix}${suffix}`)
  return { tabId, ptyId }
}

export async function assertRestoredTerminal(
  page: Page,
  worktreeId: string,
  expectedTabId: string,
  expectedOutput: string
): Promise<void> {
  await page.evaluate((id) => {
    const store = window.__store!.getState()
    store.setActiveView('terminal')
    store.setActiveWorktree(id)
  }, worktreeId)

  await expect
    .poll(
      () =>
        page.evaluate(
          ({ id, tabId }) => {
            const tabs = window.__store?.getState().tabsByWorktree[id] ?? []
            return tabs.some((tab) => tab.id === tabId)
          },
          { id: worktreeId, tabId: expectedTabId }
        ),
      {
        timeout: 20_000,
        message: `Restored terminal tab "${expectedTabId}" missing from worktree "${worktreeId}"`
      }
    )
    .toBe(true)

  await activateTerminalTabInWorkspace(page, worktreeId, expectedTabId)
  await waitForActiveTerminalManager(page, 30_000)
  const restoredPtyId = await waitForActivePanePtyId(page, 30_000)
  expect(restoredPtyId).toBeTruthy()
  await waitForTerminalOutput(page, expectedOutput, 30_000)
}

export async function assertReadmeDraftInStoreAndEditor(
  page: Page,
  worktreeId: string,
  readmePath: string,
  sentinel: string,
  label: string
): Promise<void> {
  // Visiting the workspace activates its frame-drawn tabs, openFiles, and editorDrafts in Zustand.
  await page.evaluate((id) => {
    window.__store!.getState().setActiveWorktree(id)
  }, worktreeId)

  let readmeFileId: string | null = null
  await expect
    .poll(
      async () => {
        readmeFileId = await page.evaluate(
          ({ id, filePath, expected }) => {
            const state = window.__store?.getState()
            if (!state) {
              return null
            }
            const file = state.openFiles.find(
              (entry) => entry.worktreeId === id && entry.filePath === filePath
            )
            if (!file) {
              return null
            }
            const draft = state.editorDrafts[file.id]
            return typeof draft === 'string' && draft.includes(expected) ? file.id : null
          },
          { id: worktreeId, filePath: readmePath, expected: sentinel }
        )
        return readmeFileId
      },
      { timeout: 20_000, message: `Unsaved README.md draft missing in store (${label})` }
    )
    .not.toBeNull()

  await page.evaluate(
    ({ id, fileId }) => {
      const store = window.__store!.getState()
      store.setActiveWorktree(id)
      store.setActiveFile(fileId, id)
    },
    { id: worktreeId, fileId: readmeFileId! }
  )
  await expect(page.locator('.rich-markdown-editor')).toContainText(sentinel, { timeout: 20_000 })
}
