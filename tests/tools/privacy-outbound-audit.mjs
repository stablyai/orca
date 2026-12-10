import assert from 'node:assert/strict'
import { once } from 'node:events'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { _electron as electron } from '@stablyai/playwright-test'
import { cleanupE2EDaemons } from '../e2e/desktop/electron-fixtures/electron-process-shutdown.ts'

assert.equal(process.env.ORCA_BACKGROUND_LAUNCH, '1')
const root = fileURLToPath(new URL('../../', import.meta.url))
const directory = await mkdtemp(join(tmpdir(), 'orca-privacy-audit-'))
const home = join(directory, 'home')
const project = join(directory, 'project')
const profile = join(directory, 'profile')
const spawnLog = join(directory, 'spawns.jsonl')
await Promise.all([home, project, profile].map((path) => mkdir(path)))
const env = {
  PATH: process.env.PATH,
  ...(process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot } : {}),
  ...(process.platform === 'linux'
    ? Object.fromEntries(
        ['DISPLAY', 'WAYLAND_DISPLAY', 'XDG_RUNTIME_DIR'].flatMap((key) =>
          process.env[key] ? [[key, process.env[key]]] : []
        )
      )
    : {}),
  HOME: home,
  USERPROFILE: home,
  CLAUDE_CONFIG_DIR: join(home, '.claude'),
  CODEX_HOME: join(home, '.codex'),
  ORCA_E2E_HOME_DIR: home,
  ORCA_E2E_USER_DATA_DIR: profile,
  ORCA_E2E_HEADLESS: '1',
  ORCA_DISABLE_MACOS_LOGIN_SHELL: '1',
  ORCA_BACKGROUND_LAUNCH: '1',
  ORCA_DESKTOP_CORE_OWNER: process.env.ORCA_DESKTOP_CORE_OWNER ?? 'main',
  ORCA_AUDIT_OUTBOUND: '1',
  ORCA_E2E_SPAWN_LOG: spawnLog,
  NODE_ENV: 'development',
  GIT_CONFIG_NOSYSTEM: '1'
}
const git = (...args) => execFileSync('git', args, { cwd: project, env, stdio: 'pipe' })
git('init', '-b', 'main')
git(
  '-c',
  'user.name=Orca Audit',
  '-c',
  'user.email=audit@example.invalid',
  'commit',
  '--allow-empty',
  '-m',
  'Seed workspace'
)
git('remote', 'add', 'origin', 'https://github.com/orca-privacy-audit/fixture.git')

await writeFile(
  join(profile, 'orca-data.json'),
  JSON.stringify({
    settings: {
      privacyModeEnabled: true,
      prAutoRefresh: 'default',
      telemetry: {
        optedIn: true,
        installId: '00000000-0000-4000-8000-000000000000',
        existedBeforeTelemetryRelease: false
      }
    },
    repos: [
      {
        id: '00000000-0000-4000-8000-000000000001',
        path: project,
        displayName: 'Privacy audit',
        badgeColor: '#64748b',
        addedAt: 1,
        kind: 'git',
        repoIcon: {
          type: 'image',
          source: 'favicon',
          src: 'https://www.google.com/s2/favicons?domain=example.invalid&sz=64'
        }
      }
    ],
    onboarding: { flowVersion: 2, closedAt: 1, outcome: 'completed', lastCompletedStep: 3 },
    ui: { contextualToursAutoEligible: false, projectOrderManualDefaultNoticeDismissed: true }
  })
)
console.log(`Audit data: ${directory}`)

const backendOwned = env.ORCA_DESKTOP_CORE_OWNER === 'backend'
const app = await electron.launch({ args: [join(root, 'out/main/index.js')], env })
const processExit = once(app.process(), 'exit')
app.process().once('exit', () => {
  app.process().stdin?.destroy()
  app.process().stdout?.destroy()
  app.process().stderr?.destroy()
})
let shutdownMs
try {
  const page = await app.firstWindow({ timeout: 30_000 })
  await page.setViewportSize({ width: 1440, height: 960 })
  const windows = await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows().map((window) => ({
      visible: window.isVisible(),
      focused: window.isFocused()
    }))
  )
  assert.deepEqual(windows, [{ visible: false, focused: false }])
  await (backendOwned ? auditBackendIpc(page) : auditDesktopUi(page))
} catch (error) {
  console.error('Audit scenario failed:', error)
  throw error
} finally {
  shutdownMs = await closeAuditApp()
}

async function closeAuditApp() {
  const closing = performance.now()
  if (backendOwned) {
    // The upstream backend-owned window has no synchronous renderer checkpoint handler yet.
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().forEach((window) => window.destroy())
    )
  }
  void app.close().catch(() => {})
  const deadline = AbortSignal.timeout(10_000)
  try {
    const [exitCode] = await Promise.race([
      processExit,
      once(deadline, 'abort').then(() => {
        throw new Error('Electron did not exit after requesting quit')
      })
    ])
    assert.equal(exitCode, 0)
    return Math.round(performance.now() - closing)
  } catch (error) {
    app.process().kill('SIGTERM')
    throw error
  } finally {
    const keepAlive = setTimeout(() => {}, 10_000)
    try {
      await cleanupE2EDaemons(profile)
    } finally {
      clearTimeout(keepAlive)
    }
  }
}

async function auditDesktopUi(page) {
  await page.waitForFunction(
    () => {
      const state = window.__store?.getState()
      return state?.settings?.privacyModeEnabled === true && state.workspaceSessionReady
    },
    null,
    { timeout: 20_000 }
  )

  // Simulate activity events without showing or focusing Electron's native window.
  await delay(31_000)
  for (const active of [false, true]) {
    await app.evaluate(({ app, BrowserWindow }, active) => {
      const window = BrowserWindow.getAllWindows()[0]
      const event = active ? 'focus' : 'blur'
      window.emit(event)
      app.emit(`browser-window-${event}`, {}, window)
    }, active)
    await page.evaluate((active) => {
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        value: active ? 'visible' : 'hidden'
      })
      Object.defineProperty(document, 'hidden', { configurable: true, value: !active })
      window.dispatchEvent(new Event(active ? 'focus' : 'blur'))
      document.dispatchEvent(new Event('visibilitychange'))
    }, active)
  }

  const worktreeId = await page.evaluate(
    () => Object.values(window.__store.getState().worktreesByRepo).flat()[0]?.id
  )
  assert.ok(worktreeId, 'Seeded git workspace must be visible')
  await page.evaluate((worktreeId) => {
    const state = window.__store.getState()
    state.setActiveWorktree(worktreeId)
    if (!state.rightSidebarOpen) {
      state.toggleRightSidebar()
    }
  }, worktreeId)
  const worktreeCard = page.locator('[data-worktree-card-hover-trigger]').first()
  if (await worktreeCard.isVisible()) {
    await worktreeCard.hover()
  }
  const linkPreview = await page.evaluate(() =>
    window.api.linkPreview.get({ url: 'https://example.invalid/privacy-audit' })
  )
  assert.equal(linkPreview.kind, 'unavailable')
  for (const tab of ['files', 'source-control', 'checks']) {
    await page.evaluate((tab) => window.__store.getState().setRightSidebarTab(tab), tab)
    await delay(250)
  }
  for (const pane of ['accounts', 'git', 'integrations', 'agents', 'general', 'privacy']) {
    await page.evaluate((pane) => {
      const state = window.__store.getState()
      state.openSettingsPage()
      state.openSettingsTarget({ pane, repoId: null })
    }, pane)
    await delay(300)
  }
  const privacySwitch = page.locator('#privacy-mode').getByRole('switch')
  assert.equal(await privacySwitch.getAttribute('aria-checked'), 'true')
  await page.screenshot({ path: join(directory, 'privacy.png'), animations: 'disabled' })
  const savedPreferences = await page.evaluate(async () => {
    const settings = await window.api.settings.get()
    return { optedIn: settings.telemetry.optedIn, prAutoRefresh: settings.prAutoRefresh }
  })
  assert.deepEqual(savedPreferences, { optedIn: true, prAutoRefresh: 'default' })
}

async function auditBackendIpc(page) {
  const replies = await page.evaluate(async (repoPath) => {
    const branch = { repoPath, repoId: '00000000-0000-4000-8000-000000000001', branch: 'main' }
    return Promise.all([
      window.api.linkPreview.get({ url: 'https://example.invalid/privacy-audit' }),
      window.api.hostedReview.forBranch({ ...branch, reportReadOutcome: true }),
      window.api.gh.prForBranch(branch),
      window.api.gh.workItemByOwnerRepo({
        ...branch,
        owner: 'orca-privacy-audit',
        repo: 'fixture',
        number: 1,
        type: 'issue',
        preview: true
      })
    ])
  }, project)
  assert.deepEqual(replies, [
    { kind: 'unavailable' },
    { review: null, readOutcome: 'paused' },
    null,
    null
  ])
  await delay(31_000)
}

async function readLines(path) {
  const raw = await readFile(path, 'utf8').catch((error) => {
    if (error.code !== 'ENOENT') {
      throw error
    }
    return ''
  })
  return raw
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line))
}
const events = await readLines(join(profile, 'outbound-audit.jsonl'))
const auditedProcesses = backendOwned ? ['main', 'desktop-backend'] : ['main']
for (const processName of auditedProcesses) {
  assert.ok(
    events.some((event) => event.source === 'audit-ready' && event.process === processName),
    `Outbound hooks did not start in ${processName}`
  )
}
const requests = events.filter(
  (event) => event.url && !['127.0.0.1', 'localhost', '[::1]'].includes(new URL(event.url).hostname)
)
const spawns = await readLines(spawnLog)
const executableName = (file) =>
  file
    .split(/[\\/]/)
    .at(-1)
    .toLowerCase()
    .replace(/\.(exe|cmd|bat)$/, '')
const outboundSpawns = spawns.filter(({ file, args }) => {
  const wrappedCommand = executableName(file) === 'orca-provider-exec' ? args.indexOf('--') : -1
  const executable = executableName(wrappedCommand >= 0 ? args[wrappedCommand + 1] : file)
  const commandArgs = wrappedCommand >= 0 ? args.slice(wrappedCommand + 2) : args
  if (executable === 'git') {
    return commandArgs.some((arg) => ['fetch', 'pull', 'ls-remote', 'push', 'clone'].includes(arg))
  }
  return (
    /^(gh|glab|claude|codex|agy|gemini|cursor-agent|copilot|kimi|opencode2?|grok|pi|devin|droid|omp)$/.test(
      executable
    ) &&
    !commandArgs.includes('--version') &&
    !commandArgs.includes('--help')
  )
})
console.log(JSON.stringify({ requests, outboundSpawns, shutdownMs }, null, 2))
assert.equal(requests.length + outboundSpawns.length, 0)
assert.ok(shutdownMs < 2_000, 'Shutdown should finish before the PostHog deadline')
