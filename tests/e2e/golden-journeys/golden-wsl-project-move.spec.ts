// Delete this with the cards in components/wsl-drive-project, once Orca no longer runs Windows-drive projects in WSL.
import { execFileSync } from 'node:child_process'
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, test, type ElectronApplication, type Page } from '@stablyai/playwright-test'
import type { PersistedState } from '#shared/orca-profiles/persisted-state-types'
import { buildWslExecArgs } from '#shared/shell/wsl/wsl-login-shell-command'
import { splitWorktreeId } from '#shared/worktree/id'
import { getE2ECompletedOnboardingProfile } from '../desktop/electron-fixtures/e2e-completed-onboarding-profile'
import { getElectronProcessForE2E } from '../desktop/electron-fixtures/electron-process-handle'
import { createRestartSession } from '../desktop/electron-fixtures/orca-restart'
import { readPersistedProfileState } from '../desktop/electron-fixtures/persisted-profile-state'
import { ISOLATED_GIT_CONFIG } from '../global-setup'
import {
  keepFirstWslDistroRunning,
  readFirstWslDistro
} from '../remote/wsl-hosts/wsl-golden-stub-agent'

const BRANCH = 'moving-branch'
const WORKSPACE_NAME = 'A name only Orca knows'

function run(program: string, args: string[], cwd?: string): string {
  return execFileSync(program, args, {
    cwd,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 30_000
  }).trim()
}

const windowsGit = (cwd: string, ...args: string[]): string =>
  run('git', [...ISOLATED_GIT_CONFIG, ...args], cwd)
const inDistro = (distro: string, ...command: string[]): string =>
  run('wsl.exe', buildWslExecArgs(distro, command))
const distroGit = (distro: string, cwd: string, ...args: string[]): string =>
  inDistro(distro, 'git', ...ISOLATED_GIT_CONFIG, '-C', cwd, ...args)

const commitAs = ['-c', 'user.name=Orca E2E', '-c', 'user.email=e2e@example.invalid', 'commit']

function fillProject(repo: string): void {
  windowsGit(repo, 'init', '-b', 'main')
  writeFileSync(path.join(repo, 'tracked.txt'), 'first\n')
  writeFileSync(path.join(repo, '.gitignore'), 'cache/\n')
  windowsGit(repo, 'add', '.')
  windowsGit(repo, ...commitAs, '-m', 'first')
}

/** The project as WSL users have it: on a Windows drive, run in the distro. */
async function addProjectInWsl(page: Page, repoPath: string, distro: string): Promise<string> {
  const repoId = await page.evaluate(async (target) => {
    const result = await window.api.repos.add({ path: target })
    if ('error' in result) {
      throw new Error(result.error)
    }
    return result.repo.id
  }, repoPath)
  const findProject = (): Promise<string | null> =>
    page.evaluate(async (wanted) => {
      const store = window.__store!
      await store.getState().fetchRepos({ runtimeEnvironmentId: null, throwOnError: true })
      const { projects } = store.getState()
      return projects.find(({ sourceRepoIds }) => sourceRepoIds.includes(wanted))?.id ?? null
    }, repoId)
  await expect.poll(findProject, { message: 'Orca lists the new project' }).not.toBeNull()
  await page.evaluate(
    async ([projectId, name]) => {
      await window
        .__store!.getState()
        .updateProject(
          projectId!,
          { localWindowsRuntimePreference: { kind: 'wsl', distro: name } },
          'local'
        )
    },
    [await findProject(), distro] as const
  )
  return repoId
}

/** Gives the workspace something that only Orca's own records hold. */
async function nameWorkspace(page: Page, repoId: string): Promise<void> {
  const nameIt = (): Promise<boolean> =>
    page.evaluate(
      async ([id, branch, displayName]) => {
        const { fetchWorktrees, updateWorktreeMeta } = window.__store!.getState()
        await fetchWorktrees(id)
        const workspace = window
          .__store!.getState()
          .worktreesByRepo[id]?.find((worktree) => worktree.branch.endsWith(branch))
        return (
          workspace !== undefined && (await updateWorktreeMeta(workspace.id, { displayName })).ok
        )
      },
      [repoId, BRANCH, WORKSPACE_NAME] as const
    )
  await page.evaluate(
    (id) => window.__store!.getState().updateRepo(id, { externalWorktreeVisibility: 'show' }),
    repoId
  )
  await expect
    .poll(nameIt, { message: 'Orca lists the workspace in the distro', timeout: 30_000 })
    .toBe(true)
}

/** Fails unless Orca quits by itself, which hands the move to the next start. */
async function moveAndWaitForQuit(app: ElectronApplication, page: Page): Promise<void> {
  const orca = getElectronProcessForE2E(app)
  await page.getByRole('button', { name: 'Move and restart' }).click()
  await expect
    .poll(() => orca.exitCode !== null || orca.signalCode !== null, {
      message: 'Orca quits after "Move and restart"',
      timeout: 60_000
    })
    .toBe(true)
}

type Checkout = { folder: string; commit?: string; branch?: string; locked: boolean }

function listCheckouts(repo: string): Checkout[] {
  return windowsGit(repo, 'worktree', 'list', '--porcelain')
    .split(/\r?\n\r?\n/)
    .map((block) => {
      const field = (name: string): string | undefined =>
        new RegExp(`^${name} (.*?)\\r?$`, 'm').exec(block)?.[1]
      return {
        folder: field('worktree')!,
        commit: field('HEAD'),
        branch: field('branch'),
        locked: /^locked/m.test(block)
      }
    })
}

/** Every file below a folder but Git's own, with Unix line endings. */
function readFiles(folder: string): Record<string, string> {
  return Object.fromEntries(
    readdirSync(folder, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name !== '.git')
      .map((entry) => path.join(entry.parentPath, entry.name))
      .map((file) => [
        path.relative(folder, file).replaceAll('\\', '/'),
        readFileSync(file, 'utf8').replaceAll('\r\n', '\n')
      ])
  )
}

test.describe('a project on a Windows drive that runs in WSL', () => {
  test.skip(process.platform !== 'win32', 'Needs Windows with a WSL distro')

  // oxlint-disable-next-line no-empty-pattern -- Playwright requires a destructured first argument.
  test('moves its worktree out of the distro @wsl-project-move-golden', async ({}, testInfo) => {
    const distro = readFirstWslDistro()!
    test.skip(!distro, 'No WSL distro is available on this Windows host')
    let app: ElectronApplication | undefined
    const cleanUps: (() => unknown)[] = []
    try {
      cleanUps.push(await keepFirstWslDistroRunning())
      const repo = mkdtempSync(path.join(realpathSync.native(os.tmpdir()), 'orca-e2e-wsl-move-'))
      cleanUps.push(() => rmSync(repo, { recursive: true, force: true, maxRetries: 5 }))
      fillProject(repo)
      const mainCommit = windowsGit(repo, 'rev-parse', 'HEAD')

      const distroFolder = inDistro(distro, 'mktemp', '-d', '/var/tmp/orca-e2e-wsl-move-XXXXXX')
      cleanUps.push(() => inDistro(distro, 'rm', '-rf', distroFolder))
      const oldFolder = `${distroFolder}/moving`
      const oldGit = (...args: string[]): string => distroGit(distro, oldFolder, ...args)
      const repoInDistro = inDistro(distro, 'wslpath', '-a', repo.replaceAll('\\', '/'))
      distroGit(distro, repoInDistro, 'worktree', 'add', '-b', BRANCH, oldFolder)
      inDistro(
        distro,
        'sh',
        '-c',
        `cd ${oldFolder} && mkdir cache && echo ignored > cache/note.txt && echo second >> tracked.txt && echo new > new.txt`
      )

      const session = createRestartSession(testInfo)
      cleanUps.push(() => session.dispose(app))
      const profile = getE2ECompletedOnboardingProfile()
      // The offer of the new sidebar would lie over this small window.
      writeFileSync(
        path.join(session.userDataDir, 'orca-data.json'),
        JSON.stringify({
          ...profile,
          settings: { ...profile.settings, unifiedSidebarIntro: 'dismissed' }
        })
      )
      const first = await session.launch()
      app = first.app
      const { page } = first
      await page.waitForFunction(() => window.__store?.getState().workspaceSessionReady === true)

      const repoId = await addProjectInWsl(page, repo, distro)
      await nameWorkspace(page, repoId)
      await page.evaluate((id) => {
        const state = window.__store!.getState()
        state.openSettingsTarget({ pane: 'repo', repoId: id })
        state.openSettingsPage()
      }, repoId)
      await page.getByRole('button', { name: /Hosts & runtime/ }).click()

      // Uncommitted files: no move is offered, and nothing has moved.
      await page.getByRole('button', { name: 'Check if they can move' }).click()
      const checkAgain = page.getByRole('button', { name: 'Check again' })
      await expect(checkAgain, 'Orca refuses to move uncommitted files').toBeVisible({
        timeout: 30_000
      })
      expect(oldGit('symbolic-ref', 'HEAD'), 'The refused move left the branch alone').toBe(
        `refs/heads/${BRANCH}`
      )
      expect(listCheckouts(repo), 'The refused move made no new folder').toHaveLength(2)

      oldGit('add', '.')
      oldGit(...commitAs, '-m', 'second')
      const commit = oldGit('rev-parse', 'HEAD')
      await checkAgain.click()
      await page.getByRole('button', { name: 'Move to Windows…' }).click({ timeout: 30_000 })
      await moveAndWaitForQuit(app, page)
      await session.close(app)

      // The next start finishes the move before its window opens.
      const second = await session.launch()
      app = second.app
      await second.page.waitForFunction(
        () => window.__store?.getState().workspaceSessionReady === true
      )
      await session.close(app)

      const checkouts = listCheckouts(repo)
      const [main] = checkouts
      const old = checkouts.find(({ folder }) => folder === oldFolder)
      const moved = checkouts.find(({ branch }) => branch === `refs/heads/${BRANCH}`)!
      expect(checkouts, 'The repo, the old folder and the new one').toHaveLength(3)
      expect(main, 'The main checkout stays as it was').toMatchObject({
        commit: mainCommit,
        branch: 'refs/heads/main'
      })
      expect(windowsGit(repo, 'status', '--porcelain'), 'The main checkout is clean').toBe('')
      expect(old, 'The old folder keeps its commit without the branch, safe from prune').toEqual({
        folder: oldFolder,
        commit,
        branch: undefined,
        locked: true
      })
      expect(moved, 'A folder on the Windows drive has the branch').toEqual({
        folder: expect.stringMatching(/^[A-Za-z]:\//),
        commit,
        branch: `refs/heads/${BRANCH}`,
        locked: false
      })
      expect(windowsGit(moved.folder, 'status', '--porcelain'), 'The new folder is clean').toBe('')
      expect(readFiles(moved.folder), 'The new folder has every committed file').toEqual({
        '.gitignore': 'cache/\n',
        'tracked.txt': 'first\nsecond\n',
        'new.txt': 'new\n'
      })
      expect(
        inDistro(
          distro,
          'sh',
          '-c',
          `cd ${oldFolder} && cat .gitignore tracked.txt new.txt cache/note.txt`
        ),
        'The old folder keeps all its files, the ignored one too'
      ).toBe('cache/\nfirst\nsecond\nnew\nignored')
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the profile this Orca just wrote.
      const { projects, worktreeMeta } = readPersistedProfileState(
        session.userDataDir
      ) as unknown as Pick<PersistedState, 'projects' | 'worktreeMeta'>
      expect(
        Object.entries(worktreeMeta)
          .filter(([, { displayName }]) => displayName === WORKSPACE_NAME)
          .map(([id]) => splitWorktreeId(id)?.worktreePath.replaceAll('\\', '/')),
        'The saved workspace follows to the new folder'
      ).toEqual([moved.folder])
      expect(
        projects.find(({ sourceRepoIds }) => sourceRepoIds.includes(repoId))
          ?.localWindowsRuntimePreference,
        'The saved project uses Git for Windows and stays in its distro'
      ).toEqual({ kind: 'wsl', distro, git: 'windows-host' })
    } finally {
      for (const cleanUp of cleanUps.toReversed()) {
        // Thrown from here, it would hide why the test failed.
        await Promise.resolve()
          .then(cleanUp)
          .catch((error: unknown) => console.warn('[e2e] Cleaning up failed:', error))
      }
    }
  })
})
