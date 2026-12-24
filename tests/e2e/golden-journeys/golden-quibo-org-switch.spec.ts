import { expect, test, type Locator, type Page } from '@stablyai/playwright-test'
import {
  attachRepoAndOpenTerminal,
  createRestartSession
} from '../desktop/electron-fixtures/orca-restart'
import { cleanupTestRepository } from '../global-teardown'
import { createSeededTestRepo } from '../workspaces/repository-fixtures/seeded-test-repo'

const org = (page: Page, name: string) =>
  page
    .locator('[data-quibo-org-rail]')
    .getByRole('button', { name: new RegExp(`^Organisation: ${name}`) })

test('Organisation switch shows the section root of the new organisation, and the Lead stays in chat mode @golden', async () => {
  const testInfo = test.info()
  const { startSmokeEngine, writeSmokeProfile } =
    await import('../../../config/scripts/quibo-cdp-smoke-engine.mjs')
  const repoPath = createSeededTestRepo({ publishPath: false })
  // acme-api is checked out at the test repo, so a terminal there is Acme Robotics' own.
  process.env.QUIBO_SMOKE_ACME_API_PATH = repoPath
  const engine = await startSmokeEngine(0)
  const session = createRestartSession(testInfo, { ORCA_BACKGROUND_LAUNCH: '1' })
  let app: Awaited<ReturnType<typeof session.launch>>['app'] | undefined
  try {
    const address = engine.address()
    if (!address || typeof address === 'string') {
      throw new Error('The smoke engine has no TCP port')
    }
    writeSmokeProfile(session.userDataDir, address.port)
    const launched = await session.launch()
    app = launched.app
    const { page } = launched
    await page.setViewportSize({ width: 1400, height: 900 })
    const content = page.locator('[data-workspace-shell-content]')
    const rail = page.locator('[data-quibo-org-rail]')
    await expect(rail).toBeVisible({ timeout: 30_000 })
    await expect(rail).not.toHaveAttribute('aria-busy', 'true', { timeout: 30_000 })
    await expect(org(page, 'Acme Robotics')).toHaveAttribute('aria-current', 'true')

    const sidebarAgents = page
      .getByTestId('quibo-sidebar-agents')
      .getByTestId('quibo-sidebar-agent')
    const agentsList = page.getByTestId('quibo-agents-list')
    const agentsBack = page.getByTestId('quibo-agents-back')

    await test.step('The Lead stays listed when it is continued in chat', async () => {
      const worktreeId = await attachRepoAndOpenTerminal(page, repoPath)
      // The organisation's Lead: a terminal named <organisation>-lead in a project of its own.
      const lead = await page.evaluate((worktreeId) => {
        const store = window.__store
        if (!store) {
          throw new Error('Store unavailable')
        }
        const state = store.getState()
        const tab = (state.tabsByWorktree[worktreeId] ?? [])[0] ?? state.createTab(worktreeId)
        if (!tab) {
          throw new Error('No terminal tab')
        }
        state.setTabCustomTitle(tab.id, 'acme-robotics-lead')
        return { tabId: tab.id }
      }, worktreeId)
      await page.getByTestId('quibo-nav-agents').click()
      const leadListed = await sidebarAgents
        .filter({ hasText: 'Lead' })
        .waitFor({ state: 'visible', timeout: 10_000 })
        .then(() => true)
        .catch(() => false)
      test.info().annotations.push({ type: 'lead-in-terminal', description: String(leadListed) })
      expect(leadListed, 'the Lead is listed while it runs in a terminal').toBe(true)

      // What "Continue in chat" leaves behind: the terminal is closed and a chat tab takes its
      // place. Here the chat carries the Lead's name as its own label.
      await page.evaluate(
        ({ worktreeId, tabId }) => {
          const store = window.__store!
          const sessionId = 'chat-session-lead'
          store.setState((s) => {
            const unified = (s.unifiedTabsByWorktree[worktreeId] ?? []).filter(
              (tab) => tab.entityId !== tabId
            )
            const chat = {
              id: `structured-agent-session-${sessionId}`,
              entityId: sessionId,
              groupId: unified[0]?.groupId ?? 'group',
              worktreeId,
              contentType: 'agent-session' as const,
              label: 'Claude Chat',
              // Named by the person, as a chat can be.
              customLabel: 'acme-robotics-lead',
              color: null,
              sortOrder: 0,
              createdAt: Date.now(),
              agentSessionAgent: 'claude' as const
            }
            return {
              tabsByWorktree: {
                ...s.tabsByWorktree,
                [worktreeId]: (s.tabsByWorktree[worktreeId] ?? []).filter((tab) => tab.id !== tabId)
              },
              ptyIdsByTabId: { ...s.ptyIdsByTabId, [tabId]: [] },
              unifiedTabsByWorktree: {
                ...s.unifiedTabsByWorktree,
                [worktreeId]: [...unified, chat]
              }
            }
          })
        },
        { worktreeId, tabId: lead.tabId }
      )
      await expect(sidebarAgents.filter({ hasText: 'Lead' })).toBeVisible()
      await expect(
        page.getByTestId('quibo-standing-agents').getByTestId('quibo-standing-agent')
      ).toContainText('Lead')
    })

    await test.step('Switching organisation from every sub-page lands on the section root', async () => {
      const drawer = page.getByTestId('quibo-ticket-drawer')
      const tasks = page.getByTestId('quibo-tasks-view')
      const pipeline = page.getByTestId('quibo-pipeline')
      const apps = page.getByTestId('quibo-apps-view')
      const nav = (id: string) => page.getByTestId(`quibo-nav-${id}`)
      const sections: {
        id: string
        root: Locator
        openSubPage?: () => Promise<Locator>
      }[] = [
        { id: 'home', root: content.getByRole('heading', { level: 1, name: 'Control room' }) },
        {
          id: 'tasks',
          root: tasks,
          openSubPage: async () => {
            await tasks.getByRole('button', { name: 'Add retry budget to the sync worker' }).click()
            await expect(drawer).toBeVisible()
            return drawer
          }
        },
        {
          id: 'agents',
          root: agentsList,
          openSubPage: async () => {
            await page
              .getByTestId('quibo-standing-agents')
              .getByTestId('quibo-standing-agent')
              .first()
              .click()
            return agentsBack
          }
        },
        {
          id: 'factory',
          root: pipeline,
          openSubPage: async () => {
            await pipeline
              .getByRole('button', { name: 'Add retry budget to the sync worker' })
              .click()
            await expect(drawer).toBeVisible()
            return drawer
          }
        },
        { id: 'workflows', root: page.getByTestId('quibo-workflows-view') },
        {
          id: 'apps',
          root: apps.getByRole('heading', { level: 1, name: 'Apps' }),
          openSubPage: async () => {
            await apps.getByText('acme-api', { exact: true }).first().click()
            return apps.getByRole('heading', { level: 1, name: 'acme-api' })
          }
        },
        { id: 'automations', root: content.getByText('Start from a template') }
      ]
      for (const { id, root, openSubPage } of sections) {
        await org(page, 'Acme Robotics').click()
        if (id === 'automations') {
          await nav('more').click()
        }
        await nav(id).click()
        const subPage = await openSubPage?.()
        if (subPage) {
          await expect(subPage).toBeVisible()
        }
        await org(page, 'Side Project').click()
        await expect(org(page, 'Side Project')).toHaveAttribute('aria-current', 'true')
        await expect(nav(id)).toHaveAttribute('aria-current', 'page')
        await expect(root).toBeVisible()
        if (subPage) {
          await expect(subPage).toBeHidden()
        }
      }
    })
  } finally {
    await session.dispose(app)
    cleanupTestRepository(repoPath)
    engine.closeAllConnections()
    await new Promise((resolve) => engine.close(resolve))
  }
})
