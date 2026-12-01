import { expect } from '@stablyai/playwright-test'
import path from 'node:path'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'
import { test } from '../desktop/electron-fixtures/orca-app'
import { activateGoldenWorktree } from './golden-source-control'

test.use({
  trace: 'off',
  orcaAppExtraArgs: process.platform === 'darwin' ? ['--use-mock-keychain'] : []
})
test('CNB reviews use the Git remote and share existing configuration with Tasks @golden', async ({
  electronApp,
  orcaPage: page,
  seededRepoPath
}, info) => {
  const git = (...args: string[]) => execFileSync('git', args, { cwd: seededRepoPath })
  const reviewForBranch = (branch: string) =>
    page.evaluate((branch) => {
      const repo = window.__store!.getState().repos[0]!
      return window.api.hostedReview.forBranch({
        repoId: repo.id,
        repoPath: repo.path,
        branch,
        userRefresh: true
      })
    }, branch)
  const alternateWorktree = `${seededRepoPath}-cnb-alternate`
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.setViewportSize({ width: 1440, height: 900 })
  const secure = await page.evaluate(async (fixture) => {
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
    await window.__store!.getState().updateSettings({
      uiLanguage: 'en',
      experimentalAppRail: true,
      showTasksButton: true,
      defaultTaskSource: 'github',
      botsEnabled: false,
      openLinksInApp: false
    })
    const config = await host.cnbNativeTasks!({ mode: 'config' })
    await host.cnbNativeTasks!({ mode: 'configure', repo: '' })
    return config.protected
  }, path.resolve('tests/e2e/fixtures/cnb-task-provider'))
  if (process.platform === 'darwin') {
    expect(secure).toBe(true)
  }
  const replacementToken = crypto.randomUUID()
  await electronApp.evaluate(
    ({ shell }, { secure, replacementToken }) => {
      const openedUrls: string[] = []
      Object.assign(globalThis, { cnbFixtureOpenedUrls: openedUrls })
      shell.openExternal = async (url) => {
        openedUrls.push(url)
      }
      const fetch = globalThis.fetch
      let recoveryPostCount = 0
      Object.assign(globalThis, { cnbFixtureRecoveryPostCount: 0 })
      globalThis.fetch = (input, init) => {
        const url = new URL(input instanceof Request ? input.url : input)
        if (url.hostname !== 'api.cnb.cool') {
          return fetch(input, init)
        }
        const authorization = new Headers(init?.headers).get('Authorization')
        const legacy = authorization === 'Bearer fixture-legacy-review-token'
        const replacement = authorization === `Bearer ${replacementToken}`
        if (secure && !legacy && !replacement) {
          return Promise.resolve(new Response(null, { status: 401 }))
        }
        const pull = {
          number: '18',
          title: legacy ? 'Legacy CNB review' : 'Native CNB review',
          state: 'open',
          head: { ref: 'refs/heads/fix/association', sha: 'a'.repeat(40) },
          base: { ref: 'refs/heads/main' }
        }
        const alternatePull = {
          ...pull,
          number: '21',
          title: 'Alternate CNB review',
          state: 'closed',
          head: { ...pull.head, ref: 'refs/heads/fix/alternate' }
        }
        const otherRepoPull = {
          ...pull,
          number: '22',
          title: 'Unrelated fork review',
          head: { ...pull.head, repo: { path: 'fixture/unrelated' } }
        }
        const recoveredPull = {
          ...pull,
          number: '20',
          title: 'Recover the fixture review',
          head: { ...pull.head, ref: 'refs/heads/fix/lost-receipt' }
        }
        if (init?.method === 'POST' && url.pathname === '/fixture/reviews/-/pulls') {
          const body = JSON.parse(String(init.body))
          if (body.head === 'fix/lost-receipt') {
            recoveryPostCount += 1
            Object.assign(globalThis, { cnbFixtureRecoveryPostCount: recoveryPostCount })
            return Promise.resolve(new Response(null, { status: 503 }))
          }
          if (
            body.base === 'main' &&
            body.head === 'fix/create-review' &&
            body.title === 'Create a fixture review' &&
            body.body === 'Fixture body' &&
            replacement
          ) {
            return Promise.resolve(Response.json({ number: '19' }, { status: 201 }))
          }
          return Promise.resolve(new Response(null, { status: 422 }))
        }
        switch (url.pathname) {
          case '/user/token/introspect':
            return Promise.resolve(Response.json({ scopes: ['repo-pr:r', 'repo-issue:r'] }))
          case '/fixture/reviews/-/pulls':
            return Promise.resolve(
              Response.json([
                otherRepoPull,
                pull,
                alternatePull,
                ...(recoveryPostCount ? [recoveredPull] : [])
              ])
            )
          case '/fixture/other-repo/-/pulls':
            return Promise.resolve(Response.json([{ ...pull, title: 'Other repository review' }]))
          case '/fixture/other-repo/-/pulls/18/files':
            return Promise.resolve(Response.json([{ filename: 'other-repo.md', status: 'add' }]))
          case '/fixture/other-repo/-/pulls/18/commit-statuses':
            return Promise.resolve(
              Response.json({
                state: 'success',
                statuses: [{ context: 'other repo check', state: 'success' }]
              })
            )
          case '/fixture/reviews/-/pulls/18/files':
            return Promise.resolve(
              Response.json([
                { filename: 'docs/review.md', status: 'add' },
                { filename: 'src/review.ts', status: 'modify' }
              ])
            )
          case '/fixture/reviews/-/pulls/21/files':
            return Promise.resolve(Response.json([{ filename: 'alternate.md', status: 'add' }]))
          case '/fixture/reviews/-/pulls/21/commit-statuses':
            return Promise.resolve(
              Response.json({
                state: 'pending',
                statuses: [{ context: 'alternate', state: 'pending' }]
              })
            )
          case '/fixture/reviews/-/pulls/18/commit-statuses':
            return Promise.resolve(
              Response.json({
                state: 'success',
                sha: 'b'.repeat(40),
                statuses: [
                  {
                    state: 'success',
                    context: 'lint',
                    target_url: 'https://cnb.cool/fixture/reviews/-/build/lint'
                  },
                  {
                    state: 'success',
                    context: 'unit tests',
                    target_url: 'https://cnb.cool/fixture/reviews/-/build/unit?tab=logs'
                  },
                  { state: 'success', context: 'no build URL' }
                ]
              })
            )
          default:
            return Promise.resolve(new Response(null, { status: 404 }))
        }
      }
    },
    { secure, replacementToken }
  )
  git('config', 'remote.origin.url', 'git@cnb.cool:fixture/reviews.git')
  git('config', 'remote.origin.fetch', '+refs/heads/*:refs/remotes/origin/*')
  git('branch', '-m', 'fix/association')
  await page.locator('[data-app-rail-item="tasks"]').click()
  await page.getByRole('button', { name: 'Browse CNB tasks' }).click()
  const link = page.getByRole('button', { name: 'Configure CNB', exact: true })
  await expect(link).toHaveCount(1)
  await page.screenshot({ path: info.outputPath('empty-tasks.png') })
  await link.click()
  const repo = page.getByRole('textbox', { name: 'CNB repository', exact: true })
  await expect(repo).toHaveValue('')
  await repo.fill('https://cnb.cool/fixture/updated.git')
  await page.getByRole('button', { name: 'Save repository' }).click()
  await expect(page.getByRole('button', { name: 'Save repository' })).toBeDisabled()
  const token = page
    .locator('input[type="password"]')
    .and(page.getByLabel('Access token', { exact: true }))
  const tokenIsEmpty = () => token.evaluate((input: HTMLInputElement) => input.value === '')
  if (secure) {
    await expect(page.getByRole('button', { name: 'Remove token' })).toBeVisible()
    await expect.poll(tokenIsEmpty).toBe(true)
    expect(await reviewForBranch('fix/association')).toMatchObject({
      number: 18,
      title: 'Legacy CNB review'
    })
    await page.getByRole('button', { name: 'Remove token' }).click()
    await expect(page.getByRole('button', { name: 'Remove token' })).toHaveCount(0)
    await expect(reviewForBranch('fix/association')).rejects.toThrow('CNB HTTP 401')
    await token.click()
    await page.keyboard.insertText(replacementToken)
    await page.getByRole('button', { name: 'Save token' }).click()
    await expect(page.getByRole('button', { name: 'Remove token' })).toBeVisible()
    await expect.poll(tokenIsEmpty).toBe(true)
  } else {
    await expect(token).toBeDisabled()
  }
  await page.getByRole('button', { name: 'Back to app' }).click()
  await expect(
    page.getByRole('button', { name: 'Persist the workspace association' })
  ).toBeVisible()
  await expect(page.getByText('CNB · fixture/updated')).toBeVisible()
  await expect(page.getByRole('button', { name: 'CNB', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true'
  )
  if (secure) {
    await expect(link).toHaveCount(0)
  }
  await page.screenshot({ path: info.outputPath('connected-tasks.png') })
  await page.evaluate(async () => {
    const state = window.__store!.getState()
    await state.updateSettings({ botsEnabled: true })
    const response = await window.api.runtime.call({
      method: 'bots.create',
      params: { name: 'Connector fixture' }
    })
    if (!response.ok) {
      throw new Error('Could not create fixture bot')
    }
    state.openSettingsTarget({ pane: 'bots', repoId: null })
    state.openSettingsPage()
  })
  await page.getByRole('button', { name: 'Connector fixture', exact: true }).first().click()
  await page
    .getByRole('button', { name: /Connectors/ })
    .last()
    .click()
  await expect(page.getByRole('button', { name: /CNB/ })).toHaveCount(0)
  await page.getByRole('button', { name: 'Integrations', exact: true }).click()
  const providers = page.locator('[data-settings-group]').filter({ hasText: 'Review providers' })
  await expect(providers.getByText('CNB', { exact: true })).toBeVisible()
  await expect(providers.getByText('Gitea', { exact: true })).toBeVisible()
  await expect(repo).toHaveValue('fixture/updated')
  if (secure) {
    await expect(page.getByRole('button', { name: 'Remove token' })).toBeVisible()
    await expect.poll(tokenIsEmpty).toBe(true)
  }
  await repo.scrollIntoViewIfNeeded()
  if (secure) {
    await expect(providers.getByText('Token scopes · repo-pr:r, repo-issue:r')).toBeVisible()
  }
  await page.screenshot({ path: info.outputPath('integration-provider.png') })
  await page.getByRole('button', { name: 'Back to app' }).click()
  await page.getByRole('button', { name: 'Checks', exact: true }).last().click()
  await page.getByRole('tab', { name: 'Build history' }).click()
  await expect(page.getByRole('alert')).toContainText('403')
  await link.click()
  await expect(providers.getByText('CNB', { exact: true })).toBeInViewport()
  await expect(repo).toHaveValue('fixture/updated')
  await page.evaluate(async () => {
    await window.api.plugins.setEnabled({ pluginKey: 'local.cnb-tasks', enabled: false })
  })
  await expect(repo).toHaveValue('fixture/updated')
  const review = await reviewForBranch('fix/association')
  expect(review).toMatchObject({
    provider: 'cnb',
    number: 18,
    title: 'Native CNB review',
    url: 'https://cnb.cool/fixture/reviews/-/pulls/18',
    status: 'success',
    checksSummary: { total: 3, passed: 3 }
  })
  await page.getByRole('button', { name: 'Back to app' }).click()
  await page.getByRole('button', { name: 'Workspaces', exact: true }).click()
  await activateGoldenWorktree(page, seededRepoPath, seededRepoPath)
  await page.evaluate(() => {
    const state = window.__store!.getState()
    state.setRightSidebarOpen(true)
    state.setRightSidebarTab('source-control')
  })
  const openReview = (number: number) =>
    page
      .getByRole('button', { name: `PR #${number}`, exact: true })
      .filter({ visible: true })
      .first()
      .click()
  await expect(
    page.getByRole('button', { name: 'PR #18', exact: true }).filter({ visible: true }).first()
  ).toBeVisible()
  await page.screenshot({ path: info.outputPath('native-source-control.png') })
  await openReview(18)
  await page.getByRole('button', { name: 'Refresh', exact: true }).click()
  await expect(page.getByText('Native CNB review', { exact: true })).toBeVisible()
  await expect(page.getByText('open', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Changed files' }).click()
  await expect(page.getByText('docs/review.md', { exact: true })).toBeVisible()
  await expect(page.getByText('src/review.ts', { exact: true })).toBeVisible()
  await expect(page.getByText('no build URL', { exact: true })).toBeVisible()
  await page.screenshot({ path: info.outputPath('native-review-and-checks.png') })
  const externalCheck = (name: string) =>
    page
      .getByText(name, { exact: true })
      .locator('..')
      .getByRole('button', { name: 'Open check details' })
  await externalCheck('lint').click()
  await externalCheck('unit tests').click()
  await expect(externalCheck('no build URL')).toHaveCount(0)
  await page.getByText('no build URL', { exact: true }).click()
  await expect(page.getByText('No inline details are available for this check.')).toBeVisible()
  await expect
    .poll(() =>
      electronApp.evaluate(() =>
        'cnbFixtureOpenedUrls' in globalThis ? globalThis.cnbFixtureOpenedUrls : null
      )
    )
    .toEqual([
      'https://cnb.cool/fixture/reviews/-/build/lint',
      'https://cnb.cool/fixture/reviews/-/build/unit?tab=logs'
    ])
  git('worktree', 'add', '-b', 'fix/alternate', alternateWorktree)
  try {
    await activateGoldenWorktree(page, seededRepoPath, alternateWorktree)
    await page.getByRole('button', { name: /Source Control/ }).click()
    await openReview(21)
    await expect(page.getByText('Alternate CNB review', { exact: true })).toBeVisible()
    await expect(page.getByText('closed', { exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Changed files' }).click()
    await expect(page.getByText('alternate.md', { exact: true })).toBeVisible()
    await expect(page.getByText('docs/review.md', { exact: true })).toHaveCount(0)
    await expect(page.getByText('no build URL', { exact: true })).toHaveCount(0)
  } finally {
    await activateGoldenWorktree(page, seededRepoPath, seededRepoPath)
    git('worktree', 'remove', alternateWorktree, '--force')
  }
  const otherRepo = mkdtempSync(path.join(tmpdir(), 'orca-cnb-other-repo-'))
  try {
    git('clone', '--branch', 'fix/association', '--', seededRepoPath, otherRepo)
    execFileSync(
      'git',
      ['remote', 'set-url', 'origin', 'https://cnb.cool/fixture/other-repo.git'],
      { cwd: otherRepo }
    )
    await page.evaluate(async (repoPath) => {
      await window.__store!.getState().addRepoPath(repoPath, 'git', { runtimeEnvironmentId: null })
    }, otherRepo)
    await activateGoldenWorktree(page, otherRepo, otherRepo)
    await page.getByRole('button', { name: /Source Control/ }).click()
    await openReview(18)
    await expect(page.getByText('Other repository review', { exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Changed files' }).click()
    await expect(page.getByText('other-repo.md', { exact: true })).toBeVisible()
    await expect(page.getByText('other repo check', { exact: true })).toBeVisible()
    await expect(page.getByText('docs/review.md', { exact: true })).toHaveCount(0)
  } finally {
    await activateGoldenWorktree(page, seededRepoPath, seededRepoPath)
    rmSync(otherRepo, { recursive: true, force: true })
  }
  if (secure) {
    git('branch', '-m', 'fix/create-review')
    git('update-ref', 'refs/remotes/origin/main', 'HEAD')
    git('update-ref', 'refs/remotes/origin/fix/create-review', 'HEAD')
    git('branch', '--set-upstream-to=origin/fix/create-review')
    const { eligibility, result } = await page.evaluate(async () => {
      const repo = window.__store!.getState().repos[0]!
      const context = { repoId: repo.id, repoPath: repo.path, base: 'main' }
      const eligibility = await window.api.hostedReview.getCreationEligibility({
        ...context,
        branch: 'fix/create-review',
        hasUpstream: true,
        ahead: 0,
        behind: 0,
        hasUncommittedChanges: false
      })
      const result = await window.api.hostedReview.create({
        ...context,
        provider: 'cnb',
        head: 'fix/create-review',
        title: 'Create a fixture review',
        body: 'Fixture body',
        draft: false
      })
      return { eligibility, result }
    })
    expect(eligibility).toMatchObject({ provider: 'cnb', canCreate: true })
    expect(result).toEqual({
      ok: true,
      number: 19,
      url: 'https://cnb.cool/fixture/reviews/-/pulls/19'
    })

    git('branch', '-m', 'fix/lost-receipt')
    git('update-ref', 'refs/remotes/origin/fix/lost-receipt', 'HEAD')
    git('branch', '--set-upstream-to=origin/fix/lost-receipt')
    const submitRecoveryReview = () =>
      page.evaluate(() => {
        const repo = window.__store!.getState().repos[0]!
        return window.api.hostedReview.create({
          repoId: repo.id,
          repoPath: repo.path,
          provider: 'cnb',
          base: 'main',
          head: 'fix/lost-receipt',
          title: 'Recover the fixture review',
          draft: false
        })
      })
    expect(await submitRecoveryReview()).toMatchObject({
      ok: false,
      code: 'unknown_completion',
      reason: 'creation_unconfirmed'
    })
    expect(await reviewForBranch('fix/lost-receipt')).toMatchObject({ number: 20 })
    expect(await submitRecoveryReview()).toMatchObject({
      ok: false,
      code: 'already_exists',
      existingReview: { number: 20 }
    })
    const recoveryPostCount = await electronApp.evaluate(() =>
      'cnbFixtureRecoveryPostCount' in globalThis ? globalThis.cnbFixtureRecoveryPostCount : null
    )
    expect(recoveryPostCount).toBe(1)
  }
})
