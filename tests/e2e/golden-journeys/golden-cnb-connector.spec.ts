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
  const fixtureGit = (cwd: string, ...args: string[]) =>
    execFileSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', ...args], {
      cwd
    })
  const git = (...args: string[]) => fixtureGit(seededRepoPath, ...args)
  const reviewForBranch = (branch: string, userRefresh = true) =>
    page.evaluate(
      ({ branch, userRefresh }) => {
        const repo = window.__store!.getState().repos[0]!
        return window.api.hostedReview.forBranch({
          repoId: repo.id,
          repoPath: repo.path,
          branch,
          userRefresh
        })
      },
      { branch, userRefresh }
    )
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
  const mergedHead = git('rev-parse', 'HEAD').toString().trim()
  await electronApp.evaluate(
    ({ shell, safeStorage, session }, { secure, replacementToken, mergedHead }) => {
      const encrypt = safeStorage.encryptString.bind(safeStorage)
      let failFirstSave = true
      safeStorage.encryptString = (value) => {
        if (failFirstSave && value === replacementToken) {
          failFirstSave = false
          throw new Error('Fixture keyring write failure')
        }
        return encrypt(value)
      }
      const openedUrls: string[] = []
      Object.assign(globalThis, { cnbFixtureOpenedUrls: openedUrls })
      shell.openExternal = async (url) => {
        openedUrls.push(url)
      }
      const httpSession = session.defaultSession
      const fetch = httpSession.fetch.bind(httpSession)
      let recoveryPostCount = 0
      let created = false
      const associationPages: number[] = []
      Object.assign(globalThis, { cnbFixtureAssociationPages: associationPages })
      Object.assign(globalThis, { cnbFixtureRecoveryPostCount: 0 })
      httpSession.fetch = (input, init) => {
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
        const mergedPull = {
          ...pull,
          number: '23',
          title: 'Merged CNB review',
          state: 'merged',
          head: { ref: 'refs/heads/fix/merged', sha: mergedHead }
        }
        const createdPull = {
          ...pull,
          number: '19',
          title: 'Create a fixture review',
          head: { ...pull.head, ref: 'refs/heads/fix/create-review' }
        }
        const closedCreatePull = {
          ...createdPull,
          number: '24',
          state: 'closed',
          title: 'Previously closed CNB review'
        }
        const recoveredPull = {
          ...pull,
          number: '20',
          title: 'Recover the fixture review',
          head: { ...pull.head, ref: 'refs/heads/fix/lost-receipt' }
        }
        if (init?.method === 'POST' && url.pathname === '/fixture/reviews/-/pulls') {
          if (!replacement) {
            return Promise.resolve(new Response(null, { status: 403 }))
          }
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
            body.body === 'Fixture body'
          ) {
            created = true
            return Promise.resolve(Response.json(createdPull, { status: 201 }))
          }
          return Promise.resolve(new Response(null, { status: 422 }))
        }
        switch (url.pathname) {
          case '/user/token/introspect':
            return Promise.resolve(
              Response.json({ scopes: [replacement ? 'repo-pr:rw' : 'repo-pr:r'] })
            )
          case '/fixture/reviews/-/pulls': {
            const page = Number(url.searchParams.get('page') ?? '1')
            const pageSize = Number(url.searchParams.get('page_size') ?? '10')
            const state = url.searchParams.get('state') ?? 'open'
            const ordered = [
              alternatePull,
              closedCreatePull,
              ...Array.from({ length: 1_000 }, (_, index) => ({
                ...otherRepoPull,
                number: String(100 + index)
              })),
              mergedPull,
              pull,
              ...(created ? [createdPull] : []),
              ...(recoveryPostCount ? [recoveredPull] : [])
            ]
            const rows = ordered
              .filter((row) => state === 'all' || row.state === state)
              .slice((page - 1) * pageSize, page * pageSize)
            if (state === 'open' && rows.some((row) => row.number === pull.number)) {
              associationPages.push(page)
            }
            return Promise.resolve(Response.json(rows))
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
    { secure, replacementToken, mergedHead }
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
    await expect(providers.getByText('Token scopes · repo-pr:r', { exact: true })).toBeVisible()
    expect(await reviewForBranch('fix/association')).toMatchObject({
      number: 18,
      title: 'Legacy CNB review'
    })
    await page.getByRole('button', { name: 'Remove token' }).click()
    await expect(page.getByRole('button', { name: 'Remove token' })).toHaveCount(0)
    await expect(reviewForBranch('fix/association', false)).rejects.toThrow('CNB HTTP 401')
    await token.click()
    await page.keyboard.insertText(replacementToken)
    const saveToken = page.getByRole('button', { name: 'Save token' })
    await saveToken.click()
    await expect(page.getByText('Could not update the token. Check the OS keyring.')).toBeVisible()
    expect(await tokenIsEmpty()).toBe(false)
    await saveToken.click()
    await expect(page.getByRole('button', { name: 'Remove token' })).toBeVisible()
    await expect.poll(tokenIsEmpty).toBe(true)
    expect(await reviewForBranch('fix/association', false)).toMatchObject({
      title: 'Native CNB review'
    })
  } else {
    await expect(token).toBeDisabled()
  }
  await token.scrollIntoViewIfNeeded()
  if (secure) {
    await expect(providers.getByText('Token scopes · repo-pr:rw')).toBeVisible()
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
  const associationPages = await electronApp.evaluate(() =>
    'cnbFixtureAssociationPages' in globalThis ? globalThis.cnbFixtureAssociationPages : null
  )
  expect(associationPages).toEqual(expect.arrayContaining([11]))
  await page.getByRole('button', { name: 'Back to app' }).click()
  await activateGoldenWorktree(page, seededRepoPath, seededRepoPath)
  await page.evaluate(() => {
    const state = window.__store!.getState()
    state.setRightSidebarOpen(true)
    state.setRightSidebarTab('source-control')
  })
  const openReview = (number: number) =>
    page
      .getByRole('button', { name: new RegExp(`^PR #${number}(?: · |$)`) })
      .filter({ visible: true })
      .first()
      .click()
  await expect(
    page
      .getByRole('button', { name: 'PR #18 · Checks passing', exact: true })
      .filter({ visible: true })
      .first()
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
  const mergedWorktree = `${seededRepoPath}-cnb-merged`
  git('worktree', 'add', '-b', 'fix/merged', mergedWorktree)
  try {
    await activateGoldenWorktree(page, seededRepoPath, mergedWorktree)
    const sourceControl = page.getByRole('button', { name: /Source Control/ })
    await sourceControl.click()
    await openReview(23)
    const mergedTitle = page.getByText('Merged CNB review', { exact: true })
    await expect(mergedTitle).toBeVisible()
    await expect(page.getByText('merged', { exact: true })).toBeVisible()

    fixtureGit(mergedWorktree, 'commit', '--allow-empty', '-m', 'Move past the merged head')
    const nextHead = fixtureGit(mergedWorktree, 'rev-parse', 'HEAD').toString().trim()
    await expect
      .poll(() =>
        page.evaluate(async () => {
          const store = window.__store!
          const { activeRepoId, activeWorktreeId } = store.getState()
          if (!activeRepoId || !activeWorktreeId) {
            return null
          }
          await store.getState().fetchWorktrees(activeRepoId, { forceFresh: true })
          const state = store.getState()
          return state.getKnownWorktreeById(
            activeWorktreeId,
            state.activeWorkspaceExecutionHostId ?? undefined
          )?.head
        })
      )
      .toBe(nextHead)
    await page.getByRole('button', { name: 'Refresh', exact: true }).click()
    await expect(mergedTitle).toHaveCount(0)
    await sourceControl.click()
    await expect(page.getByRole('button', { name: /^PR #23(?: · |$)/ })).toHaveCount(0)
  } finally {
    await activateGoldenWorktree(page, seededRepoPath, seededRepoPath)
    git('worktree', 'remove', mergedWorktree, '--force')
  }
  const otherRepo = mkdtempSync(path.join(tmpdir(), 'orca-cnb-other-repo-'))
  try {
    git('clone', '--branch', 'fix/association', '--', seededRepoPath, otherRepo)
    fixtureGit(otherRepo, 'remote', 'set-url', 'origin', 'https://cnb.cool/fixture/other-repo.git')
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
      const branchGit = (...args: string[]) => fixtureGit(worktree, ...args)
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
    await withPushedBranch('fix/create-review', async () => {
      await page.getByRole('button', { name: /Source Control/ }).click()
      await expect(page.getByRole('button', { name: /^PR #24(?: · |$)/ })).toBeVisible()
      await page.getByPlaceholder('Title', { exact: true }).fill('Create a fixture review')
      await page.getByPlaceholder('Description (optional)').fill('Fixture body')
      await page.getByRole('button', { name: 'Create PR', exact: true }).click()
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
