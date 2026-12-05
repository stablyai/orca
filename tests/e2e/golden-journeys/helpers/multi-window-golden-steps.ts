import { expect, type ElectronApplication, type Page } from '@stablyai/playwright-test'
import { waitForSessionReady } from '../../desktop/renderer-probes/store'
import { waitForActivePanePtyId } from '../../terminal/input/terminal'
import { splitMarkerEchoCommand } from '../../terminal/input/terminal-marker-echo-command'
import {
  execInTerminal,
  waitForActiveTerminalManager,
  waitForTerminalOutput
} from '../../terminal/layout/terminal-pane-operations'
import { getTerminalContent } from '../../terminal/layout/terminal-pane-identity'
import { waitForPtyShellEcho } from '../../terminal/lifecycle/terminal-pty-readiness'
import { isValidGitRepo } from '../../workspaces/repository-fixtures/seeded-test-repo'
import { findPageByWindowKey } from './multi-window-golden-assertions'
import {
  activateTerminalTabInWorkspace,
  readShellPidInTerminal
} from './multi-window-pane-move-probes'

export async function attachGitRepo(
  page: Page,
  repoPath: string,
  minWorktrees = 2
): Promise<{ repoId: string; primaryWorktreeId: string; worktreeIds: string[] }> {
  if (!isValidGitRepo(repoPath)) {
    throw new Error(`attachGitRepo: ${repoPath} is not a git repo`)
  }
  const repoId = await page.evaluate(async (targetPath) => {
    const result = await window.api.repos.add({ path: targetPath })
    if ('error' in result) {
      throw new Error(result.error)
    }
    return result.repo.id
  }, repoPath)

  await expect
    .poll(
      () =>
        page.evaluate(async (id) => {
          const store = window.__store
          if (!store) {
            return false
          }
          await store.getState().fetchRepos({ runtimeEnvironmentId: null, throwOnError: true })
          const repo = store.getState().repos.find((candidate) => candidate.id === id)
          if (!repo) {
            return false
          }
          await store.getState().updateRepo(repo.id, { externalWorktreeVisibility: 'show' })
          return true
        }, repoId),
      { timeout: 30_000, message: `Repo ${repoPath} did not load in store` }
    )
    .toBe(true)

  let worktrees: { id: string; isMainWorktree: boolean }[] = []
  await expect
    .poll(
      async () => {
        worktrees = await page.evaluate(async (id) => {
          const store = window.__store
          if (!store) {
            return []
          }
          await store.getState().fetchWorktrees(id)
          return (store.getState().worktreesByRepo[id] ?? []).map((wt) => ({
            id: wt.id,
            isMainWorktree: wt.isMainWorktree
          }))
        }, repoId)
        return worktrees.length
      },
      { timeout: 30_000, message: `Repo ${repoPath} did not surface ${minWorktrees} worktrees` }
    )
    .toBeGreaterThanOrEqual(minWorktrees)

  const primary = worktrees.find((wt) => wt.isMainWorktree) ?? worktrees[0]!
  return { repoId, primaryWorktreeId: primary.id, worktreeIds: worktrees.map((wt) => wt.id) }
}

export async function claimNewWindow(
  page: Page,
  item:
    | { kind: 'project'; hostId: 'local'; repoId: string }
    | { kind: 'workspace'; hostId: 'local'; workspaceKey: string }
    | { kind: 'tab'; hostId: 'local'; workspaceKey: string; tabId: string }
): Promise<string> {
  const result = await page.evaluate(async (claimItem) => {
    const response = await window.api.runtime.call({
      method: 'window.claim',
      params: { item: claimItem, target: 'new-window', cause: 'user', select: true }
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
  }, item)
  expect(result.ok, `window.claim failed: ${JSON.stringify(result)}`).toBe(true)
  if (!result.ok) {
    throw new Error(`window.claim failed: ${JSON.stringify(result)}`)
  }
  return result.windowKey
}

export async function closeWindowByKey(app: ElectronApplication, targetKey: string): Promise<void> {
  await app.evaluate(async ({ BrowserWindow }, windowKey) => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (win.isDestroyed()) {
        continue
      }
      const key = await win.webContents
        .executeJavaScript('window.api?.ownership?.windowKey ?? "main"')
        .catch(() => null)
      if (key === windowKey) {
        win.close()
        return
      }
    }
    throw new Error(`Window "${windowKey}" not found to close`)
  }, targetKey)
}

export async function waitForTabWindowPage(
  app: ElectronApplication,
  windowKey: string,
  timeout = 30_000
): Promise<Page> {
  const page = await findPageByWindowKey(app, windowKey, timeout)
  await page.waitForLoadState('domcontentloaded')
  await waitForSessionReady(page)
  await expect(page.getByTestId('tab-window-move-back')).toBeVisible({ timeout: 20_000 })
  return page
}

export async function createTerminalTabAndEcho(
  page: Page,
  worktreeId: string,
  prefix: string,
  suffix: string
): Promise<{ terminalTabId: string; unifiedTabId: string; ptyId: string }> {
  const terminalTabId = await page.evaluate((id) => {
    const store = window.__store!.getState()
    store.setActiveView('terminal')
    store.setActiveWorktree(id)
    const created = store.createTab(id)
    store.setActiveTab(created.id)
    return created.id
  }, worktreeId)

  let unifiedTabId: string | null = null
  await expect
    .poll(
      async () => {
        unifiedTabId = await page.evaluate(
          ({ id, termId }) => {
            const tabs = window.__store?.getState().unifiedTabsByWorktree[id] ?? []
            return (
              tabs.find((tab) => tab.contentType === 'terminal' && tab.entityId === termId)?.id ??
              null
            )
          },
          { id: worktreeId, termId: terminalTabId }
        )
        return unifiedTabId
      },
      { timeout: 20_000, message: `Unified tab for terminal "${terminalTabId}" never appeared` }
    )
    .not.toBeNull()

  await activateTerminalTabInWorkspace(page, worktreeId, terminalTabId)
  await waitForActiveTerminalManager(page, 30_000)
  const ptyId = await waitForActivePanePtyId(page, 30_000)
  await waitForPtyShellEcho(page, ptyId, 20_000)
  await execInTerminal(page, ptyId, splitMarkerEchoCommand(prefix, suffix))
  await waitForTerminalOutput(page, `${prefix}${suffix}`)
  return { terminalTabId, unifiedTabId: unifiedTabId!, ptyId }
}

export async function assertTerminalMarkersExactlyOnce(
  page: Page,
  markers: readonly string[],
  label: string
): Promise<void> {
  for (const marker of markers) {
    await waitForTerminalOutput(page, marker, 20_000, 32_000)
  }
  const content = await getTerminalContent(page, 32_000)
  for (const marker of markers) {
    const occurrences = content.split(marker).length - 1
    expect(occurrences, `Marker "${marker}" (${label}) count in terminal output`).toBe(1)
  }
}

export async function assertTabLiveAndEcho(args: {
  page: Page
  worktreeId: string
  terminalTabId: string
  expectedPtyId: string
  expectedPid: string
  pidTag: string
  echoPrefix: string
  echoSuffix: string
  expectedMarkers: readonly string[]
  label: string
}): Promise<void> {
  await activateTerminalTabInWorkspace(args.page, args.worktreeId, args.terminalTabId)
  await waitForActiveTerminalManager(args.page, 30_000)
  expect(await waitForActivePanePtyId(args.page, 30_000)).toBe(args.expectedPtyId)
  expect(await readShellPidInTerminal(args.page, args.expectedPtyId, args.pidTag)).toBe(
    args.expectedPid
  )
  await execInTerminal(
    args.page,
    args.expectedPtyId,
    splitMarkerEchoCommand(args.echoPrefix, args.echoSuffix)
  )
  await assertTerminalMarkersExactlyOnce(args.page, args.expectedMarkers, args.label)
}

export async function splitTerminalInTabWindow(
  tabPage: Page,
  worktreeId: string,
  existingUnifiedTabId: string
): Promise<{ unifiedTabId: string; terminalTabId: string; ptyId: string }> {
  const besideGroupId = await tabPage.evaluate(
    (id) => window.__store?.getState().groupsByWorktree[id]?.[0]?.id ?? null,
    worktreeId
  )
  expect(besideGroupId).toBeTruthy()
  const reply = await tabPage.evaluate(
    async ({ ws, groupId }) => {
      const response = await window.api.runtime.call({
        method: 'layout.apply',
        params: {
          command: {
            type: 'createTerminalTab',
            workspace: ws,
            tabId: crypto.randomUUID(),
            leafId: crypto.randomUUID(),
            groupId: crypto.randomUUID(),
            split: { besideGroupId: groupId, direction: 'right' }
          }
        }
      })
      const result =
        response && typeof response === 'object' && 'result' in response ? response.result : null
      return result && typeof result === 'object' ? result : null
    },
    { ws: worktreeId, groupId: besideGroupId! }
  )
  expect(reply && 'ok' in reply && reply.ok === true).toBe(true)

  let created: { unifiedTabId: string; terminalTabId: string } | null = null
  await expect
    .poll(
      async () => {
        created = await tabPage.evaluate(
          ({ ws, existingId }) => {
            const state = window.__store?.getState()
            if ((state?.groupsByWorktree[ws] ?? []).length !== 2) {
              return null
            }
            const tab = (state?.unifiedTabsByWorktree[ws] ?? []).find(
              (entry) => entry.contentType === 'terminal' && entry.id !== existingId
            )
            return tab ? { unifiedTabId: tab.id, terminalTabId: tab.entityId } : null
          },
          { ws: worktreeId, existingId: existingUnifiedTabId }
        )
        return created
      },
      { timeout: 20_000, message: 'Split group inside tab window did not materialize' }
    )
    .not.toBeNull()

  await activateTerminalTabInWorkspace(tabPage, worktreeId, created!.terminalTabId)
  await waitForActiveTerminalManager(tabPage, 30_000)
  const ptyId = await waitForActivePanePtyId(tabPage, 30_000)
  await waitForPtyShellEcho(tabPage, ptyId, 20_000)
  return { ...created!, ptyId }
}
