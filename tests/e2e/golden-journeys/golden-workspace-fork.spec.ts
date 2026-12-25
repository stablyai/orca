import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Page } from '@stablyai/playwright-test'
import { expect } from '@stablyai/playwright-test'
import { test } from '../desktop/electron-fixtures/orca-app'
import { waitForActiveWorktree, waitForSessionReady } from '../desktop/renderer-probes/store'
import { dismissSetupScriptPrompts } from '../workspaces/sidebar/sidebar-setup-prompt'
import { makePaneKey } from '../../../src/shared/workspace-layout/stable-pane-id'
import { readTerminalAccessibilityText } from '../terminal/input/terminal-accessibility-tree'
import { readPaneIdentitySnapshot } from '../terminal/layout/terminal-pane-identity'
import { waitForActiveTerminalManager } from '../terminal/layout/terminal-pane-operations'
import { configureGoldenStubAgent, getGoldenStubAgentLaunchEnv } from './golden-stub-agent'

test.use({ launchEnv: getGoldenStubAgentLaunchEnv() })

function git(path: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd: path, encoding: 'utf8' }).trim()
}

async function openForkDialog(page: Page, worktreeId: string): Promise<void> {
  const name = await page.evaluate(
    (id) => window.__store?.getState().getKnownWorktreeById(id)?.displayName ?? '',
    worktreeId
  )
  // Agent rows inside the card have their own menu, so aim at the workspace's name.
  await page
    .locator(`[role="option"][data-worktree-id="${worktreeId}"]`)
    .getByText(name, { exact: true })
    .first()
    .click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Fork Agent Session…' }).click()
}

test('forks the exact workspace commit and copies changes without touching the source @golden', async ({
  orcaPage
}, testInfo) => {
  await waitForSessionReady(orcaPage)
  await dismissSetupScriptPrompts(orcaPage)
  await orcaPage.evaluate(() => window.__store?.getState().updateSettings({ uiLanguage: 'en' }))
  const parentId = await waitForActiveWorktree(orcaPage)
  const parent = await orcaPage.evaluate((id) => {
    const worktree = window.__store?.getState().getKnownWorktreeById(id)
    if (!worktree) {
      throw new Error('Seed worktree did not load')
    }
    return { path: worktree.path }
  }, parentId)
  const sourceHead = git(parent.path, 'rev-parse', 'HEAD')
  const original = readFileSync(join(parent.path, 'README.md'), 'utf8')
  const modified = `${original}\nfork proof\n`
  writeFileSync(join(parent.path, 'README.md'), modified)
  writeFileSync(join(parent.path, 'untracked-proof.txt'), 'untracked fork proof\n')
  const parentStatus = git(parent.path, 'status', '--porcelain')

  await orcaPage.setViewportSize({ width: 1280, height: 800 })
  await openForkDialog(orcaPage, parentId)
  const dialog = orcaPage.getByRole('dialog', { name: 'Fork Agent Session' })
  const copy = dialog.getByRole('checkbox', { name: 'Copy uncommitted changes' })
  await expect(copy).toBeEnabled()
  const name = 'golden-fork-child'
  await dialog.getByLabel('Workspace name').fill(name)
  await copy.click()
  await orcaPage.screenshot({ path: testInfo.outputPath('fork-dialog.png') })
  await dialog.getByRole('button', { name: 'Create fork' }).click()
  const childRow = orcaPage.getByRole('option', { name: new RegExp(name) })
  await expect(childRow).toHaveAttribute('aria-current', 'page', { timeout: 30_000 })
  const child = await orcaPage.evaluate(() => {
    const store = window.__store?.getState()
    const id = store?.activeWorktreeId
    const worktree = id ? store?.getKnownWorktreeById(id) : null
    if (!worktree) {
      throw new Error('Created worktree did not become active')
    }
    return { path: worktree.path }
  })

  expect(child.path).not.toBe(parent.path)
  expect(git(child.path, 'rev-parse', 'HEAD')).toBe(sourceHead)
  expect(readFileSync(join(child.path, 'README.md'), 'utf8')).toBe(modified)
  expect(readFileSync(join(child.path, 'untracked-proof.txt'), 'utf8')).toBe(
    'untracked fork proof\n'
  )
  expect(git(parent.path, 'status', '--porcelain')).toBe(parentStatus)
  expect(git(parent.path, 'rev-parse', 'HEAD')).toBe(sourceHead)
  await orcaPage.screenshot({ path: testInfo.outputPath('fork-created.png') })
})

test('holds the new workspace closed until a failed copy is retried @golden', async ({
  orcaPage
}, testInfo) => {
  await waitForSessionReady(orcaPage)
  await dismissSetupScriptPrompts(orcaPage)
  await orcaPage.evaluate(() => window.__store?.getState().updateSettings({ uiLanguage: 'en' }))
  const parentId = await waitForActiveWorktree(orcaPage)
  const readWorkspaces = () =>
    orcaPage.evaluate((name) => {
      const store = window.__store?.getState()
      const child = Object.values(store?.worktreesByRepo ?? {})
        .flat()
        .find((worktree) => worktree.path.endsWith(name))
      return {
        activeId: store?.activeWorktreeId,
        childPath: child?.path ?? null,
        childTabs: child ? (store?.tabsByWorktree[child.id] ?? []).length : 0
      }
    }, 'golden-paused-fork')
  const parentPath = await orcaPage.evaluate(
    (id) => window.__store?.getState().getKnownWorktreeById(id)?.path ?? '',
    parentId
  )
  writeFileSync(join(parentPath, 'planned.txt'), 'planned contents\n')
  // Git refuses to snapshot an intent-to-add entry, so the copy fails before writing anything.
  git(parentPath, 'add', '--intent-to-add', 'planned.txt')

  await openForkDialog(orcaPage, parentId)
  const dialog = orcaPage.getByRole('dialog', { name: 'Fork Agent Session' })
  await dialog.getByLabel('Workspace name').fill('golden-paused-fork')
  await dialog.getByRole('checkbox', { name: 'Copy uncommitted changes' }).click()
  await dialog.getByRole('button', { name: 'Create fork' }).click()

  const failure = orcaPage.getByRole('dialog', { name: 'Changes were not copied' })
  await expect(failure).toContainText('Git could not capture the source changes.', {
    timeout: 30_000
  })
  await orcaPage.screenshot({ path: testInfo.outputPath('fork-paused.png') })
  const paused = await readWorkspaces()
  expect(paused).toMatchObject({ activeId: parentId, childTabs: 0 })
  expect(git(paused.childPath ?? '', 'status', '--porcelain')).toBe('')

  git(parentPath, 'reset', '--quiet', '--', 'planned.txt')
  await failure.getByRole('button', { name: 'Try again' }).click()
  await expect(failure).toBeHidden({ timeout: 30_000 })
  await expect.poll(async () => (await readWorkspaces()).activeId).not.toBe(parentId)
  expect(readFileSync(join(paused.childPath ?? '', 'planned.txt'), 'utf8')).toBe(
    'planned contents\n'
  )
})

for (const agent of ['claude', 'codex'] as const) {
  test(`forks the selected ${agent} conversation using the child checkout @golden`, async ({
    orcaPage
  }) => {
    await waitForSessionReady(orcaPage)
    await dismissSetupScriptPrompts(orcaPage)
    await orcaPage.evaluate(() => window.__store?.getState().updateSettings({ uiLanguage: 'en' }))
    await configureGoldenStubAgent(orcaPage, { agent })
    const parentId = await waitForActiveWorktree(orcaPage)
    await waitForActiveTerminalManager(orcaPage)
    const pane = await readPaneIdentitySnapshot(orcaPage)
    if (!pane?.activeLeafId) {
      throw new Error('Source terminal has no active pane')
    }
    const paneKey = makePaneKey(pane.tabId, pane.activeLeafId)
    const sessionId = 'aabbccdd-1122-4334-8556-778899aabbcc'
    await orcaPage.evaluate(
      ({ parentId, tabId, paneKey, sessionId, agent }) => {
        window.__store
          ?.getState()
          .setAgentStatus(
            paneKey,
            { state: 'done', prompt: '', agentType: agent },
            'Source conversation',
            undefined,
            { worktreeId: parentId, tabId },
            { providerSession: { key: 'session_id', id: sessionId } }
          )
      },
      { parentId, tabId: pane.tabId, agent, paneKey, sessionId }
    )

    await openForkDialog(orcaPage, parentId)
    const dialog = orcaPage.getByRole('dialog', { name: 'Fork Agent Session' })
    const name = `golden-${agent}-fork`
    await dialog.getByLabel('Workspace name').fill(name)
    await dialog.getByRole('combobox', { name: 'Conversation' }).click()
    await orcaPage.getByRole('option', { name: /Source conversation/ }).click()
    await dialog.getByRole('button', { name: 'Create fork' }).click()
    await expect(orcaPage.getByRole('option', { name: new RegExp(name) })).toHaveAttribute(
      'aria-current',
      'page',
      { timeout: 30_000 }
    )
    await waitForActiveTerminalManager(orcaPage)
    await expect
      .poll(
        async () => {
          const childPane = await readPaneIdentitySnapshot(orcaPage)
          if (!childPane || childPane.tabId === pane.tabId) {
            return ''
          }
          const terminal = await readTerminalAccessibilityText(orcaPage, childPane.tabId)
          return terminal?.replaceAll(/\s+/g, ' ').trim() ?? ''
        },
        { timeout: 25_000 }
      )
      .toMatch(
        agent === 'claude'
          ? new RegExp(`GOLDEN_STUB_FORK.*${name}.*--resume ${sessionId} --fork-session`)
          : new RegExp(`GOLDEN_STUB_FORK.*${name}.*tui\\.resume_cwd=current.*fork ${sessionId}`)
      )
  })
}
