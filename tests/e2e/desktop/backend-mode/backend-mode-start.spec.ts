import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, test, type ElectronApplication, type Page } from '@stablyai/playwright-test'
import { attachRepoAndOpenTerminal, createRestartSession } from '../electron-fixtures/orca-restart'
import { waitForSessionReady } from '../renderer-probes/store'
import { createSeededTestRepo } from '../../workspaces/repository-fixtures/seeded-test-repo'
import { cleanupTestRepository } from '../../global-teardown'

const UNANSWERED_BACKEND_HANDLER_RE =
  /Backend core IPC handler is not registered: |No lazy IPC handler registered for /
const DROPPED_HOST_PUSH_MARKER = '[backend-ipc] Dropped unlisted host push channel:'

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
      const coreLoads = new Map<string, string>()
      let updaterReady = false
      let stderrBuffer = ''
      const inspectStderrLine = (line: string): void => {
        const coreLoad = line.match(/\[startup\] core-load ([\w-]+)\.js from ([\w.-]+)/)
        if (coreLoad && !coreLoads.has(coreLoad[1])) {
          coreLoads.set(coreLoad[1], coreLoad[2])
        }
        if (line.includes('[startup] updater-setup-done')) {
          updaterReady = true
        }
        if (UNANSWERED_BACKEND_HANDLER_RE.test(line) || line.includes(DROPPED_HOST_PUSH_MARKER)) {
          issues.push(line.trim())
        }
      }
      const backendLaunch = await session.launch({
        extraEnv: {
          ORCA_DESKTOP_CORE_OWNER: 'backend',
          ORCA_STARTUP_DIAGNOSTICS: '1',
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
      // Updater setup runs after paint, with a 15s fallback for a slow renderer.
      await expect.poll(() => updaterReady, { timeout: 30_000 }).toBe(true)
      const mainChunks = () =>
        backendLaunch.app.evaluate(() => {
          const { createRequire } = process.getBuiltinModule('node:module')
          return Object.keys(createRequire(process.execPath).cache).map(
            (file) => file.split(/[/\\]/).at(-1) ?? ''
          )
        })
      const browserHub = /^main-lazy-backend-browser-[\w-]{8}\.js$/
      const idle = await mainChunks()
      expect(idle.some((name) => browserHub.test(name))).toBe(false)
      // Reading installed extensions opens the same hub as a restored profile.
      await page.evaluate(() => window.api.browser.extensionsList({ profileId: 'default' }))
      const loaded = await mainChunks()
      expect(loaded.some((name) => browserHub.test(name))).toBe(true)
      const forbidden = loaded.filter(
        (name) =>
          /^packed-backend-(?:lazy-.+|(?:deferred-)?[\w-]{8})\.js$/.test(name) ||
          /^main-lazy-browser-[\w-]{8}\.js$/.test(name) ||
          /^(?:packed|main-lazy)-backend-(?:actions|tools|action-shared|tool-shared|browser-commands)-/.test(
            name
          )
      )
      expect(
        forbidden,
        'Backend main loaded an on-demand file. Defer the startup import until first use or add the required helper to BACKEND_READY_BOOT_ROOT_SUFFIXES in main-chunk-classification-rules.ts.'
      ).toEqual([])
      expect([...coreLoads.keys()]).toContainEqual(
        expect.stringMatching(/^packed-backend-core-startup-/)
      )
      expect([...coreLoads.keys()]).toContainEqual(
        expect.stringMatching(/^packed-backend-first-chat-/)
      )
      // E2E registers Windows host handlers on all platforms, so wsl-ipc and remote are live.
      expect(
        [...coreLoads]
          .filter(([name]) =>
            /^packed-backend-lazy-(misc|workspace|vault-usage)-[\w-]{8}$/.test(name)
          )
          .map(([name, caller]) => `${caller} imports ${name}.js`),
        'Defer the core import until first use or add the required helper to BACKEND_CORE_STARTUP_ROOT_SUFFIXES in main-chunk-classification-rules.ts.'
      ).toEqual([])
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

      if (stderrBuffer) {
        inspectStderrLine(stderrBuffer)
        stderrBuffer = ''
      }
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

      await session.close(backendLaunch.app)
      activeApp = undefined

      const normalLaunch = await session.launch({
        extraEnv: { ORCA_DESKTOP_CORE_OWNER: 'main' }
      })
      activeApp = normalLaunch.app
      await waitForSessionReady(normalLaunch.page)
      const normalAgents = await normalLaunch.page.evaluate(() =>
        window.api.preflight.detectAgents()
      )

      expect(probe.agents).toEqual(normalAgents)
    } finally {
      await session.dispose(activeApp)
      cleanupTestRepository(repoPath)
      rmSync(agentBin.dir, { recursive: true, force: true })
    }
  }
)
