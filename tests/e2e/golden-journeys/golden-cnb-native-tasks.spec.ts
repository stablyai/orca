import { expect, type Locator } from '@stablyai/playwright-test'
import path from 'node:path'
import { writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { test } from '../desktop/electron-fixtures/orca-app'

const url = 'https://cnb.cool/fixture/workbench/-/issues/42'

async function expectSettledTab(list: Locator, name: string) {
  await expect(list.getByRole('tab', { name, exact: true })).toHaveAttribute(
    'aria-selected',
    'true'
  )
  await expect
    .poll(() =>
      list
        .getByRole('tab')
        .evaluateAll((tabs) =>
          tabs.every(
            (tab) =>
              getComputedStyle(tab, '::after').opacity === (tab.ariaSelected === 'true' ? '1' : '0')
          )
        )
    )
    .toBe(true)
}

test('filters same-number issues and confirms the CNB workspace @golden', async ({
  orcaPage: page,
  seededRepoPath,
  electronApp
}, info) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const fixture = path.resolve('tests/e2e/fixtures/cnb-task-provider')
  await page.evaluate(async (fixture) => {
    const host = window.api.plugins
    const installed = await host.install({ kind: 'local-path', path: fixture })
    if (!installed.ok) {
      throw new Error(installed.error)
    }
    await host.consent({
      pluginKey: installed.pluginKey,
      reviewedFingerprint: installed.consentFingerprint,
      decision: 'approve'
    })
    await host.setEnabled({ pluginKey: installed.pluginKey, enabled: true })
    const store = window.__store!
    const repo = store.getState().repos[0]!
    const item = {
      id: 'fixture-issue',
      type: 'issue' as const,
      number: 42,
      title: 'GitHub fixture issue',
      state: 'open' as const,
      url: 'https://github.com/fixture/workbench/issues/42',
      labels: [],
      updatedAt: '2026-11-26T21:39:21Z',
      author: 'fixture-reviewer',
      repoId: repo.id
    }
    const githubPr = {
      ...item,
      type: 'pr' as const,
      id: 'fixture-pr',
      mergeable: 'MERGEABLE' as const,
      mergeStateStatus: 'CLEAN' as const,
      title: 'GitHub fixture pull request',
      number: 88,
      url: 'https://github.com/fixture/workbench/pull/88'
    }
    const githubItems = (query?: string) =>
      query?.includes('is:pr')
        ? [githubPr]
        : query?.includes('is:issue')
          ? [item]
          : [item, githubPr]
    store.setState({
      repos: store
        .getState()
        .repos.map((r) => ({ ...r, upstream: { owner: 'fixture', repo: 'workbench' } })),
      getCachedWorkItems: (_repo, _limit, query) => githubItems(query),
      fetchWorkItems: async (_repo, _path, _limit, query) => githubItems(query)
    })
    await store.getState().updateSettings({
      uiLanguage: 'en',
      experimentalAppRail: true,
      showTasksButton: true,
      defaultTaskSource: 'github',
      defaultTaskViewPreset: 'my-issues',
      openLinksInApp: false
    })
  }, fixture)
  await page.locator('[data-app-rail-item="tasks"]').click()
  const list = page.locator('[data-task-list-scroll="github"]')
  const github = list.getByText('GitHub fixture issue')
  const cnb = list.getByRole('button', { name: 'CNB fixture issue' })
  await page.getByRole('button', { name: 'All sources', exact: true }).click()
  await expect(github).toBeVisible()
  await expect(cnb).toBeVisible()
  await page.screenshot({ path: info.outputPath('native-issues.png') })
  const items = await page.evaluate(() => window.__store!.getState().getCachedWorkItems('', 20, ''))
  await electronApp.evaluate(({ ipcMain }, items) => {
    ipcMain.removeHandler('gh:workItemDetails')
    ipcMain.handle('gh:workItemDetails', (_e, q) => ({
      item: items!.find((i) => i.type === q.type),
      body: 'Investigate the workspace association.',
      comments: [],
      files: [],
      checks: [],
      assignees: []
    }))
  }, items)
  for (const theme of ['light', 'dark'] as const) {
    await page.evaluate(
      async (theme) => window.__store!.getState().updateSettings({ theme }),
      theme
    )
    await page.getByRole('radio', { name: 'Issues', exact: true }).click()
    await github.click()
    await expect(page.getByRole('button', { name: 'GitHub list' })).toBeVisible()
    await expect(page.getByText('Investigate the workspace association.')).toBeVisible()
    await page.screenshot({ path: info.outputPath(`github-issue-${theme}.png`) })
    await page.getByRole('button', { name: 'GitHub list' }).click()
    await page.getByRole('radio', { name: 'PRs', exact: true }).click()
    await list.getByText('GitHub fixture pull request').click()
    await expect(page.getByRole('tab', { name: /Conversation/ })).toBeVisible()
    await expect(page.getByText('Investigate the workspace association.')).toBeVisible()
    await expectSettledTab(
      page.getByRole('tablist').filter({ has: page.getByRole('tab', { name: 'Conversation' }) }),
      'Conversation'
    )
    await page.screenshot({ path: info.outputPath(`github-pr-${theme}.png`) })
    await page.getByRole('button', { name: 'Pull requests', exact: true }).click()
  }
  await page.getByRole('radio', { name: 'Issues', exact: true }).click()
  await page.getByRole('button', { name: 'GitHub', exact: true }).last().click()
  await expect(github).toBeVisible()
  await expect(cnb).toHaveCount(0)
  await page.getByRole('button', { name: 'CNB', exact: true }).click()
  await expect(cnb).toBeVisible()
  await expect(github).toHaveCount(0)
  await cnb.click()
  const detail = page.getByRole('region', { name: 'CNB fixture issue' })
  await expect(detail.getByText('Investigate the workspace association.')).toBeVisible()
  await page.screenshot({ path: info.outputPath('issue-detail.png') })
  for (const theme of ['light', 'dark'] as const) {
    await page.evaluate(
      async (theme) => window.__store!.getState().updateSettings({ theme }),
      theme
    )
    await expect(page.locator('html')).toHaveClass(theme === 'dark' ? /dark/ : /^(?!.*\bdark\b)/)
    await page.screenshot({ path: info.outputPath(`cnb-issue-${theme}.png`) })
  }
  await expect(detail.getByText('Ready for review.')).toBeVisible()
  await detail.getByRole('button', { name: 'Comment', exact: true }).click()
  const editor = page.getByRole('dialog', { name: 'Comment', exact: true })
  await editor.getByLabel('Body').fill('Confirmed with the fixture.')
  await editor.getByRole('button', { name: 'Preview request' }).click()
  await expect(editor.getByText(/POST \/fixture/)).toBeVisible()
  await page.screenshot({ path: info.outputPath('mutation-preview.png') })
  await editor.getByRole('button', { name: 'Confirm submission' }).click()
  await expect(editor.getByText(/CNB did not confirm the result/)).toBeVisible()
  await page.screenshot({ path: info.outputPath('mutation-pending.png') })
  await editor.getByRole('button', { name: 'I checked CNB. Allow a new attempt' }).click()
  await expect(detail.getByText('Confirmed with the fixture.')).toHaveCount(0)
  await editor.getByRole('button', { name: 'Preview request' }).click()
  await editor.getByRole('button', { name: 'Confirm submission' }).click()
  await expect(detail.getByText('Confirmed with the fixture.')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(cnb).toBeFocused()
  await page.getByRole('radio', { name: 'PRs', exact: true }).click()
  await page.getByRole('button', { name: 'All sources', exact: true }).click()
  await expect(list.getByText('GitHub fixture pull request')).toBeVisible()
  await expect(
    list.getByRole('button', { name: 'Persist the workspace association' })
  ).toBeVisible()
  await page.screenshot({ path: info.outputPath('native-prs.png') })
  await page.getByRole('button', { name: 'CNB', exact: true }).click()
  await list.getByRole('button', { name: 'Persist the workspace association' }).click()
  const pr = page.getByRole('region', { name: 'Persist the workspace association' })
  await expect(pr.getByText('fix/association')).toBeVisible()
  const toastClose = page.locator('[data-sonner-toast] [data-close-button]').first()
  if (await toastClose.isVisible()) {
    await toastClose.click()
  }
  for (const theme of ['light', 'dark'] as const) {
    await page.evaluate(
      async (theme) => window.__store!.getState().updateSettings({ theme }),
      theme
    )
    await expect(page.locator('html')).toHaveClass(theme === 'dark' ? /dark/ : /^(?!.*\bdark\b)/)
    await expectSettledTab(pr.getByRole('tablist'), 'Conversation')
    await page.screenshot({ path: info.outputPath(`cnb-pr-${theme}.png`) })
  }
  await page.setViewportSize({ width: 560, height: 800 })
  const more = pr.getByRole('button', { name: 'More actions' })
  await more.press('ArrowDown')
  await page.keyboard.press('End')
  await expect(page.getByRole('menuitem', { name: 'Close item' })).toBeFocused()
  await page.screenshot({ animations: 'disabled', path: info.outputPath('pr-menu-keyboard.png') })
  await page.keyboard.press('Enter')
  const closeDialog = page.getByRole('dialog', { name: 'Close item' })
  await expect(closeDialog.getByRole('button', { name: 'Preview request' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(closeDialog).toHaveCount(0)
  await expect(pr).toBeVisible()
  await page.setViewportSize({ width: 1440, height: 900 })
  await pr.getByRole('button', { name: 'More actions' }).press('ArrowDown')
  await page.getByRole('menuitem', { name: /^Link workspace/ }).click()
  await expect(page.getByRole('menuitem', { name: /^Linked workspace/ })).toHaveAttribute(
    'aria-disabled',
    'true'
  )
  await page.keyboard.press('Escape')
  await pr.getByRole('tab', { name: 'Changed files' }).click()
  await expect(pr.getByText(/return workspace.issue/)).toBeVisible()
  await expectSettledTab(pr.getByRole('tablist'), 'Changed files')
  await page.screenshot({ path: info.outputPath('pr-files.png') })
  await pr.getByRole('tab', { name: 'Checks', exact: true }).click()
  await expect(pr.getByText('Task association tests passed.')).toBeVisible()
  await expectSettledTab(pr.getByRole('tablist'), 'Checks')
  const tabStrip = pr.getByRole('tablist').locator('..')
  expect(await tabStrip.evaluate((el) => el.scrollHeight - el.clientHeight)).toBe(0)
  await page.screenshot({ path: info.outputPath('pr-checks.png') })
  await pr.getByRole('tab', { name: 'Build history' }).click()
  await expect(pr.getByText('No builds for this commit')).toBeVisible()
  await expectSettledTab(pr.getByRole('tablist'), 'Build history')
  await page.screenshot({ path: info.outputPath('empty-history.png') })
  await page.keyboard.press('Escape')
  await list.getByRole('button', { name: /^Release evidence/ }).click()
  const failed = page.getByRole('region', { name: /^Release evidence/ })
  await page.setViewportSize({ width: 560, height: 800 })
  const conversation = failed.getByRole('tab', { name: 'Conversation' })
  await conversation.focus()
  await expectSettledTab(failed.getByRole('tablist'), 'Conversation')
  await page.screenshot({ path: info.outputPath('pr-narrow.png') })
  await page.keyboard.press('ArrowRight')
  await expect(failed.getByRole('tab', { name: 'Checks' })).toBeFocused()
  await expect(failed.getByText('Failed', { exact: true }).first()).toBeVisible()
  await expect(failed.getByRole('link', { name: 'View log' })).toHaveAttribute(
    'href',
    /fixture#001$/
  )
  expect(await failed.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  await expectSettledTab(failed.getByRole('tablist'), 'Checks')
  await page.screenshot({ path: info.outputPath('failed-checks-narrow-focus.png') })
  await page.keyboard.press('End')
  const lastTab = failed.getByRole('tab', { name: 'Build history' })
  await expect(lastTab).toBeFocused()
  await expect(lastTab).toBeInViewport({ ratio: 1 })
  await page.keyboard.press('Home')
  await expect(conversation).toBeFocused()
  await expect(conversation).toBeInViewport({ ratio: 1 })
  await page.setViewportSize({ width: 1440, height: 900 })
  await failed.getByRole('tab', { name: 'Build history' }).click()
  await expect(failed.getByRole('alert')).toContainText('403')
  await expect(failed.getByText(/repo-cnb-history:r/)).toBeVisible()
  await expectSettledTab(failed.getByRole('tablist'), 'Build history')
  await page.screenshot({ path: info.outputPath('history-forbidden.png') })
  await page.keyboard.press('Escape')
  await page.getByRole('radio', { name: 'Issues', exact: true }).click()
  const trees = () =>
    execFileSync('git', ['worktree', 'list', '--porcelain'], {
      cwd: seededRepoPath,
      encoding: 'utf8'
    })
  const before = trees()
  await list.getByRole('button', { name: 'Create Workspace' }).click()
  const dialog = page.getByRole('dialog', { name: /Create (Workspace|Worktree)/i })
  await expect(dialog).toBeVisible()
  expect(trees()).toBe(before)
  await dialog.getByRole('combobox', { name: 'Project', exact: true }).click()
  await page
    .getByRole('option')
    .filter({ hasText: path.basename(seededRepoPath) })
    .click()
  if (
    await page.getByRole('option').filter({ hasText: 'GitHub fixture pull request' }).isVisible()
  ) {
    await page.keyboard.press('Escape')
  }
  await dialog.getByRole('button', { name: 'Advanced' }).click()
  await dialog.getByRole('button', { name: 'More options', exact: true }).click()
  const note = dialog.getByRole('textbox', { name: 'Note', exact: true })
  await expect(note).toHaveValue('')
  await note.fill('Edited fixture note')
  await page.screenshot({ path: info.outputPath('workspace-confirmation.png') })
  await dialog.getByRole('button', { name: /Create (Workspace|Worktree)/i }).click()
  await expect(dialog).toBeHidden({ timeout: 25000 })
  await expect.poll(trees).toContain('cnb-42')
  writeFileSync(info.outputPath('git-worktrees.txt'), trees())
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          window
            .__store!.getState()
            .allWorktrees()
            .find((w) => w.branch?.includes('cnb-42'))
            ?.linkedItems?.find((item) => item.provider === 'cnb')?.url
      )
    )
    .toBe(url)
  await expect(
    page
      .locator('[data-worktree-card-surface]')
      .filter({ hasText: 'cnb-42' })
      .locator('[data-workspace-reference-stack="cnb"]')
  ).toBeVisible()
  await page.screenshot({ path: info.outputPath('created-workspace.png') })
  expect(
    await page.evaluate(() => {
      const settings = window.__store!.getState().settings
      return [settings?.defaultTaskSource, settings?.defaultTaskViewPreset]
    })
  ).toEqual(['github', 'my-issues'])
  await page.evaluate(async () => {
    await window.api.plugins.setEnabled({ pluginKey: 'local.cnb-tasks', enabled: false })
  })
  await page.locator('[data-app-rail-item="tasks"]').click()
  await expect(page.getByRole('button', { name: 'CNB', exact: true })).toHaveCount(0)
  await expect(github).toBeVisible()
})

test('retains the configured repository through a CNB worker upgrade @golden', async ({
  orcaPage: page
}, info) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.evaluate(() => window.__store!.getState().updateSettings({ uiLanguage: 'en' }))
  const fs = await import('node:fs/promises')
  const source = info.outputPath('upgrade-source')
  await fs.cp(path.resolve('examples/plugins/cnb-tasks'), source, { recursive: true })
  const manifest = path.join(source, 'orca-plugin.json')
  const latest = await fs.readFile(manifest, 'utf8')
  await fs.writeFile(
    manifest,
    JSON.stringify({ ...JSON.parse(latest), version: '0.1.0', main: 'legacy.js' })
  )
  await fs.writeFile(
    path.join(source, 'legacy.js'),
    `export default function(orca){orca.panels.handle('config',async()=>({ok:true,value:{repo:await orca.storage.get('repo')||''}}));orca.panels.handle('configure',async q=>{await orca.storage.set('repo',q.repo);if ((await orca.host.call('secrets.protection')).status === 'os-keyring') await orca.secrets.set('token','fixture-upgrade');return {ok:true,value:q.repo}});orca.panels.handle('issues',async()=>({ok:true,value:{issues:[{number:'1',title:'Fixture legacy issue',state:'open'}],more:false}}))}`
  )
  const install = () =>
    page.evaluate(async (source) => {
      const host = window.api.plugins
      const result = await host.install({ kind: 'local-path', path: source })
      if (!result.ok) {
        throw new Error(result.error)
      }
      await host.consent({
        pluginKey: result.pluginKey,
        reviewedFingerprint: result.consentFingerprint,
        decision: 'approve'
      })
      await host.setEnabled({ pluginKey: result.pluginKey, enabled: true })
      return result.version
    }, source)
  expect(await install()).toBe('0.1.0')
  await page.evaluate(() =>
    window.api.plugins.cnbNativeTasks!({ mode: 'configure', repo: 'fixture/upgrade' })
  )
  const legacy = await page.evaluate(() => window.api.plugins.cnbNativeTasks!({ mode: 'config' }))
  expect(legacy).toMatchObject({ repo: 'fixture/upgrade', hasToken: legacy.protected })
  const legacyList = () =>
    page.evaluate(() =>
      window.api.plugins.cnbNativeTasks!({
        mode: 'read',
        kind: 'issues',
        section: 'list',
        repo: 'fixture/upgrade',
        page: 2
      })
    )
  expect((await legacyList()).rows?.[0]?.title).toBe('Fixture legacy issue')
  await expect(
    page.evaluate(() =>
      window.api.plugins.cnbNativeTasks!({
        mode: 'read',
        kind: 'issues',
        section: 'list',
        repo: 'fixture/upgrade',
        search: 'stale fixture keyword'
      })
    )
  ).rejects.toThrow('Install CNB Tasks 0.2.0')
  await fs.writeFile(manifest, latest)
  await fs.rm(path.join(source, 'legacy.js'))
  expect(await install()).toBe('0.2.0')
  const config = await page.evaluate(() => window.api.plugins.cnbNativeTasks!({ mode: 'config' }))
  expect(config).toMatchObject({
    repo: 'fixture/upgrade',
    nativeVersion: 2,
    hasToken: config.protected
  })
  const plan = await page.evaluate(() =>
    window.api.plugins.cnbNativeTasks!({
      mode: 'preview',
      repo: 'fixture/upgrade',
      kind: 'issues',
      action: 'create',
      fields: { title: 'Fixture upgrade', body: 'Local preview' }
    })
  )
  expect(plan.preview).toContain('POST /fixture/upgrade/-/issues')
  await page.evaluate(() => {
    const state = window.__store!.getState()
    state.openSettingsTarget({ pane: 'integrations', repoId: null })
    state.openSettingsPage()
  })
  await page.getByRole('button', { name: /^CNB\b/ }).click()
  await expect(page.getByRole('textbox', { name: 'CNB repository' })).toHaveValue('fixture/upgrade')
})
