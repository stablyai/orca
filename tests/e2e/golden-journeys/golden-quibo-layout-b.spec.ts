import { expect, test, type Locator } from '@stablyai/playwright-test'
import {
  attachRepoAndOpenTerminal,
  createRestartSession
} from '../desktop/electron-fixtures/orca-restart'
import { cleanupTestRepository } from '../global-teardown'
import { createSeededTestRepo } from '../workspaces/repository-fixtures/seeded-test-repo'

test('Layout B: control room, launch and resume in the ticket drawer, approve in Needs you @golden', async () => {
  const testInfo = test.info()
  // Dynamic: Playwright compiles static imports to CommonJS, where import.meta fails.
  const { SMOKE_ENGINE_TOKEN, startSmokeEngine, writeSmokeProfile } =
    await import('../../../config/scripts/quibo-cdp-smoke-engine.mjs')
  const engine = await startSmokeEngine(0)
  const repoPath = createSeededTestRepo({ publishPath: false })
  // The restart session is the fixture that exposes its profile before the app reads it.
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
    const tasks = page.getByTestId('quibo-tasks-view')
    const needsYou = page.getByTestId('quibo-needs-you-view')
    const drawer = page.getByTestId('quibo-ticket-drawer')
    const taskGroup = (status: string) => tasks.getByRole('region', { name: status, exact: true })

    await test.step('Control room loads the seeded organisation', async () => {
      const rail = page.locator('[data-quibo-org-rail]')
      await expect(rail).toBeVisible({ timeout: 30_000 })
      await expect(rail).not.toHaveAttribute('aria-busy', 'true', { timeout: 30_000 })
      await expect(
        rail.getByRole('button', { name: 'Organisation: Acme Robotics' })
      ).toHaveAttribute('aria-current', 'true')
      await expect(content).not.toHaveAttribute('aria-busy', 'true', { timeout: 30_000 })
    })

    await test.step('Tasks shows the ticket waiting for its owner', async () => {
      await page.getByTestId('quibo-nav-tasks').click()
      await expect(taskGroup('Needs owner')).toContainText('T-104 · Rotate staging API keys')
      await expect(taskGroup('In progress')).not.toContainText('T-104')
      await expect(
        taskGroup('In progress').getByRole('button', {
          name: 'Add retry budget to the sync worker'
        })
      ).toContainText('In progressBuilder')
    })

    await test.step('Agents lists standing agents and the agents on each ticket', async () => {
      await page.getByTestId('quibo-nav-agents').click()
      await expect(page.getByTestId('quibo-standing-agents')).toContainText(
        'You have no agents of your own yet.'
      )
      const ticket = page.locator('[data-testid="quibo-ticket-group"][data-ticket="T-101"]')
      await expect(ticket).toContainText('Add retry budget to the sync worker')
      await ticket.getByRole('button').first().click()
      await expect(ticket.getByTestId('quibo-ticket-worker')).toContainText('Builder')
      await page.getByTestId('quibo-nav-tasks').click()
    })

    await test.step('The sidebar invents no agent, starts one and opens an app', async () => {
      const agents = page.getByTestId('quibo-sidebar-agents')
      await expect(agents.getByTestId('quibo-sidebar-agent')).toHaveCount(0)
      await agents.getByRole('button', { name: 'New agent' }).click()
      const dialog = page.getByRole('dialog', { name: 'New bot' })
      await expect(dialog).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(dialog).toBeHidden()
      await page
        .getByTestId('quibo-sidebar-apps')
        .getByRole('button', { name: 'acme-api', exact: true })
        .click()
      await expect(
        page.getByTestId('quibo-apps-view').getByRole('heading', { name: 'acme-api' })
      ).toBeVisible()
      await page.getByTestId('quibo-nav-tasks').click()
    })

    await test.step('The organisation header counts machines, and its menu invites a person', async () => {
      const machines = page.getByTestId('quibo-org-hosts-chip')
      const settings = page.getByTestId('quibo-settings-window')
      await expect(machines).toHaveText('3/3 machines online')
      await machines.click()
      await expect(settings.getByTestId('quibo-org-page')).toContainText('build box 1')
      await page.keyboard.press('Escape')
      await expect(settings).toBeHidden()
      const nav = page.locator('[data-testid^="quibo-nav-"]')
      await expect(nav.nth(2)).toContainText('Agents')
      await expect(page.getByTestId('quibo-nav-factory')).toHaveText('Pipeline5')
      await expect(
        page.getByRole('button', { name: 'Organisation: Acme Robotics, 2 need you' })
      ).toBeVisible()

      await page.getByTestId('quibo-org-menu').click()
      await page.getByRole('menuitem', { name: 'Invite people' }).click()
      const invite = page.getByTestId('quibo-invite')
      await invite.getByLabel('Name').fill('Sam Sample')
      await invite.getByRole('button', { name: 'Add and make code' }).click()
      await expect(page.getByTestId('quibo-invite-setting')).toContainText('smoke-code@HOST')
      await page.keyboard.press('Escape')
      await expect(invite).toBeVisible()
      await invite.getByRole('button', { name: 'Done' }).click()
      await page.getByTestId('quibo-org-menu').click()
      await page.getByRole('menuitem', { name: 'Members & roles' }).click()
      await expect(settings.getByTestId('quibo-org-page')).toContainText('Sam Sample')
      await page.keyboard.press('Escape')
      await expect(settings).toBeHidden()
    })

    await test.step('A new ticket reaches the engine, opens in the drawer and shows on the board', async () => {
      await tasks.getByRole('button', { name: 'New ticket' }).click()
      const dialog = page.getByTestId('quibo-new-ticket')
      await expect(dialog).toContainText('It waits until someone presses Launch.')
      await expect(dialog.getByTestId('quibo-new-ticket-kind')).toContainText(
        'Acme Robotics has no Lead, Architect or Security running here.'
      )
      await expect(dialog.getByRole('radio', { name: 'Internal' })).toHaveCount(0)
      await dialog.getByLabel('Title').fill('Label the spare parts')
      await dialog.getByLabel('Project').click()
      await page.getByRole('option', { name: 'acme-web' }).click()
      await dialog.getByRole('button', { name: 'Add ticket' }).click()
      await expect(dialog).toBeHidden()
      await expect(drawer.getByRole('heading', { level: 2 })).toHaveText('Label the spare parts')
      await page.keyboard.press('Escape')
      await expect(
        taskGroup('Waiting for Launch').getByRole('button', { name: 'Label the spare parts' })
      ).toBeFocused()
      await tasks.getByRole('radio', { name: 'Board' }).click()
      await expect(tasks.getByTestId('quibo-tasks-board')).toContainText('Label the spare parts')
      await tasks.getByRole('radio', { name: 'List' }).click()
      await expect(taskGroup('Needs owner')).toContainText('Needs you')
    })

    await test.step('The arrows move through the rows and Enter opens one', async () => {
      const rows = tasks.locator('[data-activity-inbox-row-button]')
      const row = taskGroup('Not started').locator('[data-activity-inbox-row-button]')
      await expect(rows.first()).toContainText('Document the release checklist')
      await row.focus()
      await page.keyboard.press('ArrowDown')
      await expect(rows.nth(1)).toBeFocused()
      await page.keyboard.press('ArrowUp')
      await expect(row).toBeFocused()
      await page.keyboard.press('Enter')
      await expect(drawer.getByRole('heading', { level: 2 })).toHaveText(
        'Document the release checklist'
      )
      await page.keyboard.press('Escape')
      await expect(row).toBeFocused()
    })

    await test.step('Launch in Tasks starts an open ticket', async () => {
      await tasks.getByText('Document the release checklist').click()
      await expect(drawer).toContainText('T-105')
      await drawer.getByRole('button', { name: 'Launch', exact: true }).click()
      await expect(drawer.getByText('Launched ticket.')).toBeVisible()
      await expect(taskGroup('In progress')).toContainText('T-105 · Document the release checklist')
    })

    await test.step('The list stays usable behind the drawer, and Escape returns to its row', async () => {
      await tasks.getByText('Rotate staging API keys').click()
      await expect(drawer.getByRole('heading', { level: 2 })).toHaveText('Rotate staging API keys')
      await drawer.getByRole('button', { name: 'Open full view' }).click()
      await expect(tasks).toBeHidden()
      await page.keyboard.press('Escape')
      await expect(drawer).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(drawer).toBeHidden()
      await expect(
        taskGroup('Needs owner').getByRole('button', { name: 'Rotate staging API keys' })
      ).toBeFocused()
      await tasks.getByText('Rotate staging API keys').click()
      await drawer.getByRole('button', { name: 'Open full view' }).click()
      await expect(tasks).toBeHidden()
      await page.getByTestId('quibo-nav-tasks').click()
      await expect(drawer).toBeHidden()
      await expect(tasks).toBeVisible()
    })

    await test.step('Workflows draws the steps of the organisation', async () => {
      await page.getByTestId('quibo-nav-workflows').click()
      const steps = page.getByTestId('quibo-workflows-view').getByRole('listitem')
      await expect(steps).toHaveCount(4)
      await expect(steps.nth(2)).toContainText('If it fails: Build')
      await expect(steps.nth(3)).toContainText('Merge')
    })

    await test.step('A stuck ticket says why and opens from its banner', async () => {
      await page.getByTestId('quibo-nav-factory').click()
      const list = page.getByTestId('quibo-pipeline')
      const rows = list.getByTestId('quibo-pipeline-row')
      const banner = page.getByTestId('quibo-pipeline-stuck')
      await expect(banner).toContainText('Needs an owner decision')
      await list.getByRole('button', { name: 'Stuck 1', exact: true }).click()
      await expect(rows).toHaveCount(1)
      await banner.getByRole('button', { name: 'Open T-104', exact: true }).click()
      await expect(drawer).toContainText('T-104')
      await expect(drawer.locator('[data-ticket-steps] li')).toHaveText([
        /Spec: passed/,
        /Build: now/,
        /Test: not reached/,
        /Merge: not reached/
      ])
      await expect(drawer.locator('[aria-current="step"][data-stuck]')).toContainText('Build')
      await expect(drawer.locator('[data-ticket-stuck]')).toHaveText('Needs an owner decision')
      await expect(drawer.getByRole('region', { name: 'Messages' })).toContainText(
        'Which staging key should I use?'
      )
      await page.keyboard.press('Escape')
      await expect(drawer).toBeHidden()
    })

    await test.step('Expand adds the description, and Escape still closes the drawer', async () => {
      const row = page
        .getByTestId('quibo-pipeline')
        .getByRole('button', { name: 'Rotate staging API keys', exact: true })
      const description = drawer.getByRole('heading', { name: 'Description', exact: true })
      await row.click()
      await expect(drawer.getByRole('heading', { name: 'Pull requests' })).toBeVisible()
      await expect(description).toHaveCount(0)
      await drawer
        .getByRole('button', { name: 'Expand for links, full activity, runs & costs' })
        .click()
      await expect(description).toBeVisible()
      await expect(drawer).toContainText('Reached step Build')
      await drawer.getByRole('button', { name: 'Collapse', exact: true }).click()
      await expect(description).toHaveCount(0)
      await drawer
        .getByRole('button', { name: 'Expand for links, full activity, runs & costs' })
        .click()
      await page.keyboard.press('Escape')
      await expect(drawer).toBeHidden()
      await expect(row).toBeFocused()
      await page.getByTestId('quibo-nav-tasks').click()
    })

    await test.step('The bell opens the ticket in the drawer, and an answer launches it', async () => {
      const bell = page.getByTestId('quibo-bell')
      await expect(bell).toHaveText('2')
      await bell.click()
      await page
        .getByTestId('quibo-bell-popover')
        .getByRole('button', { name: 'Rotate staging API keys' })
        .click()
      await expect(drawer.getByRole('heading', { level: 2 })).toHaveText('Rotate staging API keys')
      await drawer.getByRole('textbox', { name: 'Your answer' }).fill('Use the new staging key')
      await drawer.getByRole('button', { name: 'Send answer' }).click()
      await expect(drawer.getByRole('region', { name: 'Messages' })).toContainText(
        'Use the new staging key'
      )
      await expect(drawer.getByRole('button', { name: 'Resume', exact: true })).toBeHidden()
      await expect(bell).toHaveText('1')
    })

    await test.step('Tasks shows the resumed ticket in progress', async () => {
      await page.getByTestId('quibo-nav-tasks').click()
      await expect(taskGroup('In progress')).toContainText('T-104 · Rotate staging API keys')
    })

    await test.step('Pipeline opens a ticket from the keyboard and returns to its row', async () => {
      await page.getByTestId('quibo-nav-factory').click()
      const list = page.getByTestId('quibo-pipeline')
      const rows = list.getByTestId('quibo-pipeline-row')
      const ticket = (name: string) => list.getByRole('button', { name, exact: true })
      // The finished ticket is out of the way until someone asks for it.
      const finished = list.getByTestId('quibo-toggle-finished')
      await expect(rows).toHaveCount(6)
      await finished.click()
      await expect(rows).toHaveCount(7)
      await finished.click()
      await expect(rows).toHaveCount(6)
      const width = (await rows.first().boundingBox())?.width
      await list.getByRole('searchbox', { name: 'Search tickets' }).press('ArrowDown')
      await expect(ticket('Label the spare parts')).toBeFocused()
      await expect(rows.first()).toContainText('Waiting for Launch')
      await page.keyboard.press('ArrowDown')
      await expect(ticket('Ship billing export as CSV')).toBeFocused()
      await page.keyboard.press('ArrowDown')
      await expect(ticket('Add retry budget to the sync worker')).toBeFocused()
      await page.keyboard.press('Enter')
      await expect(drawer).toContainText('T-101')
      expect((await rows.first().boundingBox())?.width).toBe(width)
      await page.keyboard.press('Escape')
      await expect(drawer).toBeHidden()
      await expect(ticket('Add retry budget to the sync worker')).toBeFocused()
    })

    await test.step('Runs lists only the tickets an agent holds', async () => {
      await page.getByRole('tab', { name: 'Runs', exact: true }).click()
      const rows = page.getByTestId('quibo-pipeline-row')
      await expect(rows).toHaveCount(2)
      await expect(rows.first()).toContainText('Taken by Builder on build box 1')
    })

    await test.step('A ticket that waits for Launch starts from its row', async () => {
      await page.getByTestId('quibo-nav-tasks').click()
      await taskGroup('Waiting for Launch')
        .getByRole('button', { name: 'Launch', exact: true })
        .click()
      await expect(tasks.getByText('Not started yet: Run agents is off')).toBeVisible()
      await tasks.getByText('Label the spare parts').click()
      await drawer.getByRole('button', { name: 'Launch', exact: true }).click()
      await expect(drawer.getByText('Launched ticket.')).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(taskGroup('In progress')).toContainText('Label the spare parts')
      await expect(taskGroup('Waiting for Launch')).toBeHidden()
    })

    await test.step('Internal tickets have their own group, which folds from the keyboard', async () => {
      await fetch(`http://127.0.0.1:${address.port}/rpc`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${SMOKE_ENGINE_TOKEN}` },
        body: JSON.stringify({
          method: 'tickets.createInternal',
          args: [{ title: 'Check the secrets of every app', assignedTo: 'security' }]
        })
      })
      const internal = taskGroup('Internal')
      const row = internal.getByRole('button', { name: 'Check the secrets of every app' })
      await expect(row).toContainText('Security', { timeout: 60_000 })
      const header = internal.getByRole('button', { name: 'Internal (1)' })
      await header.press('Enter')
      await expect(row).toBeHidden()
      await header.press('Enter')
      await header.press('ArrowDown')
      await expect(row).toBeFocused()
      await page.keyboard.press('Enter')
      await expect(drawer.getByRole('heading', { level: 2 })).toHaveText(
        'Check the secrets of every app'
      )
      await page.keyboard.press('Escape')
      await expect(row).toBeFocused()
    })

    await test.step('Edit ticket saves a new description', async () => {
      const dialog = page.getByTestId('quibo-edit-ticket')
      await page.keyboard.press('Enter')
      await drawer.getByRole('button', { name: 'More actions' }).click()
      await page.getByRole('menuitem', { name: 'Edit ticket…' }).click()
      await expect(dialog.getByLabel('Title')).toHaveValue('Check the secrets of every app')
      await dialog.getByLabel('Description (optional)').fill('Start with acme-api')
      await dialog.getByRole('button', { name: 'Save' }).click()
      await expect(dialog).toBeHidden()
      await expect(drawer.getByRole('button', { name: 'More actions' })).toBeFocused()
      await drawer
        .getByRole('button', { name: 'Expand for links, full activity, runs & costs' })
        .click()
      await expect(drawer).toContainText('Start with acme-api')
      await drawer.getByRole('button', { name: 'Collapse', exact: true }).click()
      await page.keyboard.press('Escape')
      await expect(drawer).toBeHidden()
    })

    await test.step('Cancel ticket asks first, then cancels the ticket', async () => {
      const row = taskGroup('Internal').getByRole('button', {
        name: 'Check the secrets of every app'
      })
      const dialog = page.getByTestId('quibo-cancel-ticket-dialog')
      const ask = async () => {
        await drawer.getByRole('button', { name: 'More actions' }).click()
        await page.getByRole('menuitem', { name: 'Cancel ticket…' }).click()
      }
      await page.keyboard.press('Enter')
      await ask()
      await expect(dialog.getByRole('button', { name: 'Keep ticket' })).toBeFocused()
      await page.keyboard.press('Escape')
      await expect(dialog).toBeHidden()
      await expect(drawer.getByRole('button', { name: 'More actions' })).toBeFocused()
      await expect(row).toBeVisible()
      await ask()
      await dialog.getByRole('button', { name: 'Cancel ticket', exact: true }).click()
      await expect(dialog).toBeHidden()
      await expect(drawer).toContainText('Cancelled')
      await expect(drawer.getByRole('button', { name: 'More actions' })).toBeHidden()
      await page.keyboard.press('Escape')
      await expect(drawer).toBeHidden()
      await expect(taskGroup('Internal')).toBeHidden()
      await tasks.getByTestId('quibo-toggle-finished').click()
      await expect(taskGroup('Internal')).toContainText('Cancelled')
    })

    await test.step('A ticket added elsewhere shows up without waiting for the poll', async () => {
      const title = 'Added from another computer'
      await fetch(`http://127.0.0.1:${address.port}/rpc`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${SMOKE_ENGINE_TOKEN}` },
        body: JSON.stringify({ method: 'tickets.create', args: [{ title }] })
      })
      // The poll reads every 10 seconds at best.
      await expect(tasks.getByRole('button', { name: title })).toBeVisible({ timeout: 4_000 })
    })

    await test.step('Approving the pending approval empties Needs you', async () => {
      await page.getByTestId('quibo-bell').click()
      await page.getByTestId('quibo-bell-see-all').click()
      await expect(needsYou.getByText('Merge PR #42 into main')).toBeVisible()
      await needsYou.getByRole('button', { name: 'Approve', exact: true }).click()
      await expect(needsYou.getByText('Approved.', { exact: true })).toBeVisible()
      await expect(needsYou.getByText('Merge PR #42 into main')).toBeHidden()
      await expect(needsYou.getByText('Nothing needs you right now')).toBeVisible()
    })

    await test.step('Settings opens over the screen and closes back to it', async () => {
      const settings = page.getByTestId('quibo-settings-window')
      const orgMenu = page.getByTestId('quibo-org-menu')
      await orgMenu.click()
      await page.getByRole('menuitem', { name: 'Org settings' }).click()
      await expect(settings.getByTestId('quibo-org-page')).toContainText('Engine online')
      const autoStart = settings.getByRole('switch', { name: 'Auto-start' })
      await expect(autoStart).not.toBeChecked()
      await autoStart.click()
      await expect(autoStart).toBeChecked()
      // Not clicked: changing it opens the system's own prompt.
      await expect(settings.getByRole('switch', { name: 'Run agents' })).not.toBeChecked()
      const sidebar = settings.locator('[data-settings-sidebar]')
      await expect(sidebar.getByRole('button', { name: 'Back to app' })).toBeHidden()
      await sidebar.getByTestId('quibo-org-page-secrets').click()
      await expect(settings.getByTestId('quibo-org-page')).toContainText('Shared by the apps')
      await sidebar.getByTestId('settings-page-general').click()
      await expect(settings.getByTestId('quibo-org-page')).toBeHidden()
      await expect(settings.getByText('Workspace folder').first()).toBeVisible()
      await expect(sidebar.locator('[aria-current="page"]')).toHaveText('General')
      await expect(needsYou).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(settings).toBeHidden()
      await expect(needsYou.getByText('Nothing needs you right now')).toBeVisible()
      await expect(orgMenu).toBeFocused()

      await launched.app.evaluate(({ BrowserWindow }) => {
        const modifiers: ('meta' | 'control')[] = [
          process.platform === 'darwin' ? 'meta' : 'control'
        ]
        BrowserWindow.getAllWindows()[0].webContents.sendInputEvent({
          type: 'keyDown',
          keyCode: ',',
          modifiers
        })
      })
      await expect(sidebar.locator('[aria-current="page"]')).toHaveText('General')
      await page.keyboard.press('Escape')
      await expect(settings).toBeHidden()
      await expect(orgMenu).toBeFocused()
    })

    await test.step('Every sidebar section goes to its root from its own sub-page', async () => {
      const nav = (id: string) => page.getByTestId(`quibo-nav-${id}`)
      const pipeline = page.getByTestId('quibo-pipeline')
      const apps = page.getByTestId('quibo-apps-view')
      const agentsBack = page.getByTestId('quibo-agents-back')
      const agentsList = page.getByTestId('quibo-agents-list')
      const openFullTicket = async (list: Locator): Promise<Locator> => {
        await list.getByRole('button', { name: 'Add retry budget to the sync worker' }).click()
        await drawer.getByRole('button', { name: 'Open full view' }).click()
        await expect(list).toBeHidden()
        return page.locator('[data-quibo-ticket-drawer="full"]')
      }
      const openRuns = async (): Promise<Locator> => {
        await content.getByRole('button', { name: 'Runs', exact: true }).click()
        return content.getByRole('textbox', { name: 'Search runs' })
      }
      const sections: { id: string; root: Locator; openSubPage?: () => Promise<Locator> }[] = [
        { id: 'home', root: content.getByRole('heading', { level: 1, name: 'Control room' }) },
        { id: 'tasks', root: tasks, openSubPage: () => openFullTicket(tasks) },
        {
          id: 'agents',
          root: agentsList,
          openSubPage: async () => {
            await attachRepoAndOpenTerminal(page, repoPath)
            await agentsList.getByRole('button', { name: 'Open terminal' }).click()
            return agentsBack
          }
        },
        { id: 'factory', root: pipeline, openSubPage: () => openFullTicket(pipeline) },
        { id: 'workflows', root: page.getByTestId('quibo-workflows-view') },
        {
          id: 'apps',
          root: apps.getByRole('heading', { level: 1, name: 'Apps' }),
          openSubPage: async () => {
            await apps.getByText('acme-api', { exact: true }).first().click()
            return apps.getByRole('heading', { level: 1, name: 'acme-api' })
          }
        },
        {
          id: 'automations',
          root: content.getByText('Start from a template'),
          openSubPage: openRuns
        }
      ]
      await nav('more').click()
      const ids = await page
        .locator('nav [data-testid^="quibo-nav-"]')
        .evaluateAll((items) => items.map((item) => item.getAttribute('data-testid')))
      // More only folds; Accounts opens Settings and is checked below.
      expect(ids.filter((id) => !/-(more|accounts)$/.test(id ?? ''))).toEqual(
        sections.map(({ id }) => `quibo-nav-${id}`)
      )
      for (const { id, root, openSubPage } of sections) {
        await nav(id).click()
        await expect(root).toBeVisible()
        const subPage = await openSubPage?.()
        if (subPage) {
          await expect(subPage).toBeVisible()
          await expect(root).toBeHidden()
        }
        await expect(nav(id)).toHaveAttribute('aria-current', 'page')
        await nav(id).click()
        await expect(root).toBeVisible()
        if (subPage) {
          await expect(subPage).toBeHidden()
        }
      }

      // Accounts opens Settings, and like every section it leaves no ticket detail behind.
      const settings = page.getByTestId('quibo-settings-window')
      for (const id of ['tasks', 'factory']) {
        const list = id === 'tasks' ? tasks : pipeline
        await nav(id).click()
        const fullTicket = await openFullTicket(list)
        await nav('accounts').click()
        await expect(settings).toBeVisible()
        await page.keyboard.press('Escape')
        await expect(settings).toBeHidden()
        await expect(fullTicket).toBeHidden()
        await expect(list).toBeVisible()
      }

      await nav('factory').click()
      await page.getByRole('tab', { name: 'Costs', exact: true }).click()
      await nav('factory').click()
      await expect(pipeline).toBeVisible()
    })

    await test.step('More closes and opens while Automations shows', async () => {
      const more = page.getByTestId('quibo-nav-more')
      const automations = page.getByTestId('quibo-nav-automations')
      await automations.click()
      await more.click()
      await expect(automations).toBeHidden()
      await expect(more).toHaveAttribute('aria-current', 'true')
      await more.click()
      await expect(automations).toHaveAttribute('aria-current', 'page')
      await expect(more).not.toHaveAttribute('aria-current')
    })
  } finally {
    await session.dispose(app)
    cleanupTestRepository(repoPath)
    engine.closeAllConnections()
    await new Promise((resolve) => engine.close(resolve))
  }
})
