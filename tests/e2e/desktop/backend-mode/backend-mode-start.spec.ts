import { expect, test, type ElectronApplication, type Page } from '@stablyai/playwright-test'
import { BACKEND_CORE_IPC_INVOKE_CHANNELS } from '../../../../src/shared/backend/backend-runtime-contract'
import { attachRepoAndOpenTerminal, createRestartSession } from '../electron-fixtures/orca-restart'
import { waitForSessionReady } from '../renderer-probes/store'
import { createSeededTestRepo } from '../../workspaces/repository-fixtures/seeded-test-repo'
import { cleanupTestRepository } from '../../global-teardown'

const WIRED_BACKEND_CHANNELS = new Set<string>(BACKEND_CORE_IPC_INVOKE_CHANNELS)
const NO_HANDLER_RE = /No handler registered for ['"]([^'"]+)['"]/

function watchStartupHealth(app: ElectronApplication, issues: string[]): void {
  const attach = (page: Page): void => {
    page.on('pageerror', (error) => {
      issues.push(`pageerror: ${error.message}`)
    })
    page.on('crash', () => {
      issues.push('renderer crashed')
    })
    page.on('console', (message) => {
      if (message.type() !== 'error') {
        return
      }
      const match = NO_HANDLER_RE.exec(message.text())
      if (match && WIRED_BACKEND_CHANNELS.has(match[1]!)) {
        issues.push(`unanswered wired channel: ${match[1]}`)
      }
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
    const session = createRestartSession(testInfo)
    let activeApp: ElectronApplication | undefined
    try {
      const issues: string[] = []
      const backendLaunch = await session.launch({
        extraEnv: { ORCA_DESKTOP_CORE_OWNER: 'backend' },
        beforeFirstWindow: async (app) => {
          watchStartupHealth(app, issues)
        },
        onStderr: (chunk) => {
          if (chunk.includes('[backend-ipc] Dropped unlisted host push channel:')) {
            issues.push(chunk.trim())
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

      expect(probe.autoState).toMatchObject({
        agent: expect.any(String),
        status: expect.any(String)
      })
      expect(probe.invalidCardError).toContain('Invalid agent CLI update choice')
      expect(probe.preflightCheck).toMatchObject({ git: expect.any(Object) })
      expect(Array.isArray(probe.agents)).toBe(true)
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
    }
  }
)
