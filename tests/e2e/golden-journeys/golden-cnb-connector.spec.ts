import path from 'node:path'
import { expect } from '@stablyai/playwright-test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'
import { test } from '../desktop/electron-fixtures/orca-app'
import { activateGoldenWorktree } from './golden-source-control'

test.use({
  trace: 'off',
  orcaAppExtraArgs: process.platform === 'darwin' ? ['--use-mock-keychain'] : []
})
test('CNB reviews use the Git remote and protected authorization @golden', async ({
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
  const secure = await page.evaluate(async () => {
    const state = window.__store!.getState()
    await state.updateSettings({ uiLanguage: 'en', openLinksInApp: false })
    return (await window.api.cnbReview!.configuration()).protected
  })
  if (secure) {
    await electronApp.evaluate(({ app, safeStorage }) => {
      const fs = process.getBuiltinModule('node:fs')!
      const path = process.getBuiltinModule('node:path')!
      const vault = path.join(app.getPath('userData'), 'plugins-data', 'local.cnb-tasks')
      fs.mkdirSync(vault, { recursive: true, mode: 0o700 })
      fs.writeFileSync(
        path.join(vault, 'secrets.json.enc'),
        JSON.stringify({
          version: 1,
          format: 'electron-safe-storage-v1',
          ciphertexts: {
            token: safeStorage.encryptString('fixture-legacy-review-token').toString('base64')
          }
        }),
        { mode: 0o600 }
      )
    })
  }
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
      let created = false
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
        const createdPull = {
          ...pull,
          number: '19',
          title: 'Create a fixture review',
          head: { ...pull.head, ref: 'refs/heads/fix/create-review' }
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
            created = true
            return Promise.resolve(Response.json(createdPull, { status: 201 }))
          }
          return Promise.resolve(new Response(null, { status: 422 }))
        }
        switch (url.pathname) {
          case '/user/token/introspect':
            return Promise.resolve(Response.json({ scopes: ['repo-pr:r', 'repo-issue:r'] }))
          case '/fixture/reviews/-/pulls': {
            const page = Number(url.searchParams.get('page'))
            const state = url.searchParams.get('state')
            const unrelated = Array.from({ length: 100 }, (_, index) => ({
              ...otherRepoPull,
              number: String(100 * page + index)
            }))
            if (state === 'open' && page <= 10) {
              return Promise.resolve(Response.json(unrelated))
            }
            if (state === 'closed') {
              return Promise.resolve(Response.json(page === 1 ? [alternatePull] : []))
            }
            return Promise.resolve(
              Response.json(
                page === 11
                  ? [
                      pull,
                      ...(created ? [createdPull] : []),
                      ...(recoveryPostCount ? [recoveredPull] : [])
                    ]
                  : state === 'all' && page <= 10
                    ? unrelated
                    : []
              )
            )
          }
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
          case '/fixture/reviews/-/pulls/19/files':
          case '/fixture/reviews/-/pulls/20/files':
            return Promise.resolve(Response.json([]))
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
            return Promise.resolve(new Response(null, { status: 500 }))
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
  await page.evaluate(() => {
    const state = window.__store!.getState()
    state.openSettingsTarget({ pane: 'integrations', repoId: null })
    state.openSettingsPage()
  })
  const providers = page.locator('[data-settings-group]').filter({ hasText: 'Review providers' })
  await expect(providers.getByText('CNB', { exact: true })).toBeVisible()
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
  await token.scrollIntoViewIfNeeded()
  if (secure) {
    await expect(providers.getByText('Token scopes · repo-pr:r, repo-issue:r')).toBeVisible()
  }
  await page.screenshot({ path: info.outputPath('integration-provider.png') })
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
    await expect(page.getByText('CNB checks are unavailable')).toBeVisible()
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
    git('update-ref', 'refs/remotes/origin/main', 'HEAD')
    const withPushedBranch = async (branch: string, exercise: (path: string) => Promise<void>) => {
      const worktree = `${seededRepoPath}-${branch.replace('/', '-')}`
      git('worktree', 'add', '-b', branch, worktree)
      const branchGit = (...args: string[]) => execFileSync('git', args, { cwd: worktree })
      try {
        branchGit('commit', '--allow-empty', '-m', 'Fixture branch change')
        branchGit('update-ref', `refs/remotes/origin/${branch}`, 'HEAD')
        branchGit('branch', `--set-upstream-to=origin/${branch}`)
        await activateGoldenWorktree(page, seededRepoPath, worktree)
        await exercise(worktree)
      } finally {
        await activateGoldenWorktree(page, seededRepoPath, seededRepoPath)
        git('worktree', 'remove', worktree, '--force')
      }
    }
    const sourceControl = page.getByRole('button', { name: /Source Control/ })
    const createReview = async (title: string, body = '') => {
      await sourceControl.click()
      await page
        .getByRole('button', {
          name: 'Create PR',
          description: 'Create a pull request for this branch',
          exact: true
        })
        .click()
      await page.getByPlaceholder('Title', { exact: true }).fill(title)
      await page.getByPlaceholder('Description (optional)').fill(body)
      await page
        .getByTestId('source-control-branch-context')
        .getByRole('button', { name: 'Create PR', exact: true })
        .click()
    }
    await withPushedBranch('fix/create-review', async () => {
      await createReview('Create a fixture review', 'Fixture body')
      await expect(page.getByText('Create a fixture review', { exact: true })).toBeVisible()
      await expect(page.getByRole('button', { name: '#19', exact: true }).first()).toBeVisible()
    })
    await withPushedBranch('fix/lost-receipt', async (worktreePath) => {
      await page.getByRole('button', { name: 'Checks', exact: true }).click()
      await page.getByPlaceholder('Title', { exact: true }).fill('Recover the fixture review')
      await page.getByRole('button', { name: 'Create PR', exact: true }).click()
      await expect(page.getByText(/creation may have completed/i)).toBeVisible()
      await page
        .getByRole('button', { name: 'Refresh', exact: true })
        .filter({ visible: true })
        .last()
        .click()
      await expect(page.getByRole('button', { name: '#20', exact: true }).first()).toBeVisible()
      await expect(page.getByText('Recover the fixture review', { exact: true })).toBeVisible()
      const duplicate = await page.evaluate(
        ({ seededRepoPath, worktreePath }) => {
          const repo = window
            .__store!.getState()
            .repos.find((candidate) => candidate.path === seededRepoPath)!
          return window.api.hostedReview.create({
            repoId: repo.id,
            repoPath: repo.path,
            worktreePath,
            provider: 'cnb',
            base: 'main',
            head: 'fix/lost-receipt',
            title: 'Recover the fixture review',
            draft: false
          })
        },
        { seededRepoPath, worktreePath }
      )
      expect(duplicate).toMatchObject({
        ok: false,
        code: 'already_exists',
        existingReview: { number: 20 }
      })
    })
    const recoveryPostCount = await electronApp.evaluate(() =>
      'cnbFixtureRecoveryPostCount' in globalThis ? globalThis.cnbFixtureRecoveryPostCount : null
    )
    expect(recoveryPostCount).toBe(1)
  }
})
