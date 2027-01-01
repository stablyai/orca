import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, test, type ElectronApplication, type Page } from '@stablyai/playwright-test'
import { attachRepoAndOpenTerminal, createRestartSession } from '../electron-fixtures/orca-restart'
import { waitForSessionReady } from '../renderer-probes/store'
import { createSeededTestRepo } from '../../workspaces/repository-fixtures/seeded-test-repo'
import { cleanupTestRepository } from '../../global-teardown'
import {
  demuxBackendPort,
  isDirectMethod
} from '../../../../src/shared/backend/backend-terminal-port-contract'

const UNANSWERED_BACKEND_HANDLER_RE =
  /Backend core IPC handler is not registered: |No lazy IPC handler registered for |Lazy group loaded without handlers for: /
const DROPPED_HOST_PUSH_MARKER = '[backend-ipc] Dropped unlisted host push channel:'

// Compares live registrations and checks the lazy groups exercised by startup.
// Calls absent in both modes and unexercised lazy handler bodies are outside this check.
const unansweredBrowser = [
  // Hosted browser viewer and SSH browser bridge control.
  'invoke:browser:remoteHostControlDisallow',
  'invoke:browser:remoteHostControlStop',
  'invoke:runtimeEnvironments:browserClientHostViewer'
]
const unansweredWsl = [
  // WSL moves and drive conversion. Only Windows has the real handlers.
  'invoke:wslDriveProject:ackRetiredNotices',
  'invoke:wslDriveProject:alignLineEndings',
  'invoke:wslDriveProject:checkWorktreeMoves',
  'invoke:wslDriveProject:convert',
  'invoke:wslDriveProject:dismissWorktreeMoveNotice',
  'invoke:wslDriveProject:mappedDrives',
  'invoke:wslDriveProject:moveWorktrees',
  'invoke:wslDriveProject:preview',
  'invoke:wslDriveProject:repairWorktrees',
  'invoke:wslDriveProject:worktreeMoveNotices',
  'invoke:wslDriveUnc:convert',
  'invoke:wslDriveUnc:listPendingRendererRewrites',
  'invoke:wslDriveUnc:recordStoreRewritten',
  'invoke:wslMove:cancel',
  'invoke:wslMove:distroRegistrations',
  'invoke:wslMove:isRunning',
  'invoke:wslMove:listKeptEdits',
  'invoke:wslMove:listPendingRendererRewrites',
  'invoke:wslMove:listStayedWorkspaces',
  'invoke:wslMove:listUnfinished',
  'invoke:wslMove:preview',
  'invoke:wslMove:recordStoreRewritten',
  'invoke:wslMove:repairWindowsGitWorktrees',
  'invoke:wslMove:start',
  'invoke:wslMoveOrchestrator:answerSleptPanes',
  'invoke:wslMoveOrchestrator:list',
  'invoke:wslMoveOrchestrator:projectOpened',
  'invoke:wslMoveOrchestrator:sleptPanesReady',
  'invoke:wslMoveOrchestrator:userAction'
]

async function readWindowIpc(app: ElectronApplication, page: Page) {
  // The browser hub installs the Web Store handler on first use in backend mode.
  await page.evaluate(() => window.api.browser.extensionsList({ profileId: 'default' }))
  return app.evaluate(({ ipcMain }) => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Electron stores invoke registrations in this map.
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, unknown> })
      ._invokeHandlers
    return {
      invoke: [...handlers.keys()],
      send: ipcMain.eventNames().filter((name): name is string => typeof name === 'string')
    }
  })
}

function expectWindowIpcParity(
  normal: Awaited<ReturnType<typeof readWindowIpc>>,
  backend: Awaited<ReturnType<typeof readWindowIpc>>
): void {
  const windows = process.platform === 'win32'
  const missing = new Set<string>()
  const answered = new Set<string>()
  for (const kind of ['invoke', 'send'] as const) {
    const registered = new Set(backend[kind])
    for (const channel of backend[kind]) {
      answered.add(`${kind}:${channel}`)
    }
    for (const channel of normal[kind]) {
      const entry = `${kind}:${channel}`
      if (registered.has(channel) || usesOtherTransport(kind, channel, backend.invoke)) {
        answered.add(entry)
      } else {
        missing.add(entry)
      }
    }
  }
  const expected = [...unansweredBrowser, ...(windows ? unansweredWsl : [])]
  expect(
    [...missing].filter((entry) => !expected.includes(entry)).sort(),
    'Missing backend IPC registrations'
  ).toEqual([])
  expect(
    expected.filter((entry) => answered.has(entry)).sort(),
    'Remove answered channels from the pending IPC list'
  ).toEqual([])
}

const terminalStream = demuxBackendPort(
  { onMessage: () => () => {}, onClose: () => () => {}, close: () => {}, postMessage: () => {} },
  'toRenderer',
  () => false,
  () => {}
)

function usesOtherTransport(
  kind: 'invoke' | 'send',
  channel: string,
  backendInvokes: string[]
): boolean {
  if (kind === 'invoke') {
    return (
      isDirectMethod(channel) ||
      channel === 'runtimeEnvironments:unsubscribe' ||
      channel === 'terminalPreview:ack' ||
      channel === 'terminalPreview:unsubscribe' ||
      channel === 'agentCliAutoUpdate:receipts' || // Internal receipts have no window caller.
      (channel === 'app:restartAsAdministrator' && process.platform !== 'win32')
    )
  }
  return (
    terminalStream.sendStream({ t: 'pty', c: channel }) ||
    terminalStream.sendStream({ t: 'tp', c: channel }) ||
    terminalStream.sendStream({ t: 'ssh', c: channel, p: null }) ||
    terminalStream.sendStream({ t: 'server', c: channel, p: null }) ||
    channel === 'speech:audioPort' || // Backend dictation sends audio over the document port.
    (channel === 'emulator:scrcpyTouch' && backendInvokes.includes(channel))
  )
}

function createStandInAgentBin(): { dir: string; pathEnv: string } {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'orca-backend-start-agent-'))
  const isWin = process.platform === 'win32'
  const binaryPath = path.join(dir, isWin ? 'pi.cmd' : 'pi')
  writeFileSync(binaryPath, isWin ? '@echo off\r\nexit /b 0\r\n' : '#!/bin/sh\nexit 0\n')
  if (!isWin) {
    chmodSync(binaryPath, 0o755)
  }
  const existingPath = process.env.PATH ?? ''
  return { dir, pathEnv: existingPath ? `${dir}${path.delimiter}${existingPath}` : dir }
}

function watchStartupHealth(app: ElectronApplication, issues: string[]): void {
  const attach = (page: Page): void => {
    page.on('pageerror', (error) => {
      issues.push(`pageerror: ${error.message}`)
    })
    page.on('crash', () => {
      issues.push('renderer crashed')
    })
  }
  for (const existing of app.windows()) {
    attach(existing)
  }
  app.on('window', attach)
}

test(
  'starts a seeded profile in backend mode without errors and matches normal-mode agent detection',
  // oxlint-disable-next-line no-empty-pattern -- Playwright test callbacks require object destructuring here.
  async ({}, testInfo) => {
    const repoPath = createSeededTestRepo()
    const agentBin = createStandInAgentBin()
    const session = createRestartSession(testInfo, { PATH: agentBin.pathEnv })
    let activeApp: ElectronApplication | undefined
    try {
      const issues: string[] = []
      let stderrBuffer = ''
      const inspectStderrLine = (line: string): void => {
        if (UNANSWERED_BACKEND_HANDLER_RE.test(line) || line.includes(DROPPED_HOST_PUSH_MARKER)) {
          issues.push(line.trim())
        }
      }
      const backendLaunch = await session.launch({
        extraEnv: {
          ORCA_DESKTOP_CORE_OWNER: 'backend',
          ORCA_E2E_CHECK_BACKEND_IPC: '1',
          ORCA_DESKTOP_BUN_AOT_CORE_RUNTIME: ''
        },
        beforeFirstWindow: async (app) => {
          watchStartupHealth(app, issues)
        },
        onStderr: (chunk) => {
          stderrBuffer += chunk
          const lines = stderrBuffer.split(/\r?\n/)
          stderrBuffer = lines.pop() ?? ''
          for (const line of lines) {
            inspectStderrLine(line)
          }
        }
      })
      activeApp = backendLaunch.app
      const { page } = backendLaunch
      await attachRepoAndOpenTerminal(page, repoPath)

      const probe = await page.evaluate(async () => {
        const autoState = await window.api.agentCliAutoUpdate.getState()
        await window.api.agentCliAutoUpdate.evaluate()
        let invalidCardError: string | null = null
        try {
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Deliberately passes an invalid mode to verify backend handler validation.
          await window.api.agentCliAutoUpdate.answerCard('invalid' as 'auto')
        } catch (error) {
          invalidCardError = error instanceof Error ? error.message : String(error)
        }
        const [preflightCheck, agents, zcode, avatarCapability] = await Promise.all([
          window.api.preflight.check(),
          window.api.preflight.detectAgents(),
          window.api.preflight.zcodeInteractiveCapability(),
          window.api.avatarGeneration.capability()
        ])
        await window.api.avatarGeneration.cancel({ requestId: 'backend-mode-start-probe' })
        return { autoState, invalidCardError, preflightCheck, agents, zcode, avatarCapability }
      })

      const flushStderr = (): void => {
        if (stderrBuffer) {
          inspectStderrLine(stderrBuffer)
          stderrBuffer = ''
        }
      }
      flushStderr()
      expect(probe.autoState).toMatchObject({
        agent: expect.any(String),
        status: expect.any(String)
      })
      expect(probe.invalidCardError).toContain('Invalid agent CLI update choice')
      expect(probe.preflightCheck).toMatchObject({ git: expect.any(Object) })
      expect(probe.agents).toContain('pi')
      expect(probe.zcode).toBeDefined()
      expect(Array.isArray(probe.avatarCapability.agents)).toBe(true)
      expect(issues).toEqual([])

      const backendIpc = await test.step('Read backend-mode window IPC', () =>
        readWindowIpc(backendLaunch.app, page))
      await session.close(backendLaunch.app)
      activeApp = undefined
      flushStderr()
      expect(issues).toEqual([])

      const normalLaunch = await session.launch({
        extraEnv: { ORCA_DESKTOP_CORE_OWNER: 'main' }
      })
      activeApp = normalLaunch.app
      await waitForSessionReady(normalLaunch.page)
      const normalAgents = await normalLaunch.page.evaluate(() =>
        window.api.preflight.detectAgents()
      )

      expect(probe.agents).toEqual(normalAgents)
      await test.step('Compare normal-mode window IPC with backend mode', async () => {
        expectWindowIpcParity(await readWindowIpc(normalLaunch.app, normalLaunch.page), backendIpc)
      })
    } finally {
      await session.dispose(activeApp)
      cleanupTestRepository(repoPath)
      rmSync(agentBin.dir, { recursive: true, force: true })
    }
  }
)

test(
  'a core crash during VM creation keeps one interrupted computer for Destroy without replaying create',
  // oxlint-disable-next-line no-empty-pattern -- Playwright test callbacks require object destructuring here.
  async ({}, testInfo) => {
    const repoPath = createSeededTestRepo()
    const session = createRestartSession(testInfo, { ORCA_DESKTOP_CORE_OWNER: 'backend' })
    let activeApp: ElectronApplication | undefined
    try {
      writeFileSync(
        path.join(repoPath, 'orca.yaml'),
        JSON.stringify({
          environmentRecipes: [
            {
              id: 'fixture',
              name: 'Fixture',
              create: 'node fixture.cjs',
              destroy: 'node fixture.cjs destroy'
            }
          ]
        })
      )
      writeFileSync(
        path.join(repoPath, 'fixture.cjs'),
        `
        const fs = require('node:fs')
        if (process.argv[2] === 'destroy') {
          fs.writeFileSync('destroyed', 'yes')
        } else {
          fs.appendFileSync('starts', 'started\\n')
          setInterval(() => {
            if (fs.existsSync('destroyed')) process.exit()
          }, 100)
          setTimeout(() => process.exit(1), 30000).unref()
        }
      `
      )
      const { app, page } = await session.launch()
      activeApp = app
      await waitForSessionReady(page)
      const repoId = await page.evaluate(async (location) => {
        const added = await window.api.repos.add({ path: location })
        if ('error' in added) {
          throw new Error(added.error)
        }
        const id = added.repo.id
        await window.api.ui.set({ trustedOrcaHooks: { [id]: { all: { approvedAt: Date.now() } } } })
        return id
      }, repoPath)
      const pending = page.evaluate(
        (repoId) =>
          window.api.ephemeralVm.provision({ repoId, recipeId: 'fixture' }).catch(() => null),
        repoId
      )
      const starts = path.join(repoPath, 'starts')
      await expect.poll(() => existsSync(starts)).toBe(true)
      const runtimeFile = path.join(session.userDataDir, 'orca-runtime.json')
      const readCorePid = (): number | null => {
        try {
          return JSON.parse(readFileSync(runtimeFile, 'utf8')).pid ?? null
        } catch {
          return null
        }
      }
      const pid = readCorePid()
      if (!pid) {
        throw new Error('Missing backend core PID')
      }
      const owned = await app.evaluate(({ app }) =>
        app
          .getAppMetrics()
          .filter((child) => child.type === 'Utility')
          .map((child) => child.pid)
      )
      expect(owned).toContain(pid)
      process.kill(pid, 'SIGKILL')
      expect(await pending).toBeNull()
      await expect
        .poll(
          async () => {
            const nextPid = readCorePid()
            if (!nextPid || nextPid === pid) {
              return false
            }
            return page.evaluate(() =>
              window.api.repos
                .list()
                .then((repos) => repos.length > 0)
                .catch(() => false)
            )
          },
          { timeout: 30_000 }
        )
        .toBe(true)
      await page.evaluate(() => {
        const state = window.__store!.getState()
        state.openSettingsTarget({ pane: 'servers', repoId: null })
        state.openSettingsPage()
      })
      const runtimes = page.locator('[data-settings-section="temporary-vm-runtimes"]')
      await expect(
        runtimes.getByText(
          'Orca stopped while this VM was being created. Destroy it to release any provider resources.'
        )
      ).toHaveCount(1, { timeout: 30_000 })
      const destroy = runtimes.getByRole('button', { name: 'Cleanup', exact: true })
      await expect(destroy).toHaveCount(1)
      await destroy.click()
      await expect(runtimes).toHaveCount(0, { timeout: 30_000 })
      expect(existsSync(path.join(repoPath, 'destroyed'))).toBe(true)
      expect(readFileSync(starts, 'utf8')).toBe('started\n')
    } finally {
      await session.dispose(activeApp)
      cleanupTestRepository(repoPath)
    }
  }
)
