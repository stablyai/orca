// Two projects in the real app: scripted agents (OSC 7501, not real agents) in two projects' workspaces
// exchange real orchestration mail across projects, then the owner puts the second workspace to sleep
// from the sidebar and wakes it again. Sleeping workspaces are hidden from the Hotel by default and only
// counted; nothing is shown as working that is not. The first project's agent is the control throughout.
import path from 'node:path'
import { mkdirSync, readFileSync } from 'node:fs'
import { expect, type Page } from '@stablyai/playwright-test'
import { test } from '../../desktop/electron-fixtures/orca-app'
import { startHiddenRendererFrameCapture } from '../../desktop/electron-fixtures/hidden-renderer-frame-capture'
import {
  ensureTerminalVisible,
  waitForActiveWorktree,
  waitForSessionReady
} from '../../desktop/renderer-probes/store'
import {
  activateWorkspaceByClick,
  sleepWorkspaceViaSidebar
} from '../../workspaces/sleep/slept-workspace-probe'
import {
  chip,
  declineThemeOffer,
  evidenceDir,
  HOTEL,
  hotelMenuChoices,
  mail,
  openHotelFromMenu,
  quietIsolatedProfile,
  residentCount,
  showHotelAlone,
  sizeHiddenWindow,
  startAgent,
  tell,
  type Agent
} from './hotel-native-drivers'
import { addFolderProjects } from './hotel-projects'
import { isProcessAlive } from './hotel-host-truth'

/** The scripted program's own process id, from its ready line; a missing or malformed one fails. */
function programPid(agent: Agent): number {
  const pid = Number(
    /HOTEL_PROGRAM_READY handle=\S+ pid=(\d+)/.exec(readFileSync(agent.log, 'utf8'))?.[1]
  )
  if (!Number.isInteger(pid) || pid <= 0) {
    throw new Error(`No valid process id in ${agent.log}`)
  }
  return pid
}

/** Residents the project filter offers for `project` (none once nobody there is shown). */
async function projectOption(page: Page, project: string): Promise<number> {
  return (await hotelMenuChoices(page, 'Project')).filter((choice) => choice.includes(project))
    .length
}

test.describe('Hotel and sleeping workspaces', () => {
  test('shows cross-project mail, hides a slept workspace by default, and shows its agent again only once it runs', async ({
    electronApp,
    orcaPage: page
  }, testInfo) => {
    // Three scripted agents in two projects, mail, then sleep and wake, each awaited up to 30 s.
    test.setTimeout(180_000)
    const out = evidenceDir(testInfo)
    mkdirSync(testInfo.outputDir, { recursive: true })
    const shot = async (name: string): Promise<void> => {
      await showHotelAlone(page, true)
      await declineThemeOffer(page)
      await page.screenshot({ path: path.join(out, name) })
    }
    await waitForSessionReady(page)
    const main = await waitForActiveWorktree(page)
    await ensureTerminalVisible(page)
    await quietIsolatedProfile(page)
    await sizeHiddenWindow(electronApp)
    const stopCapture = await startHiddenRendererFrameCapture(page)
    try {
      const control = await startAgent(
        page,
        path.join(testInfo.outputDir, 'control.log'),
        'claude-code'
      )
      await tell(page, control, 'working Keep the build green', 'HOTEL_PROGRAM_REPORTED working')
      const [sleepy] = await addFolderProjects(page, path.join(testInfo.outputDir, 'projects'), [
        'sleepy'
      ])
      const enterSleepy = async (): Promise<void> => {
        await page.evaluate(
          ({ worktree, tab }) => {
            const state = window.__store!.getState()
            state.setActiveWorktree(worktree)
            state.activateTab(tab, { worktreeId: worktree })
          },
          { worktree: sleepy!.worktreeId, tab: sleepy!.tabId }
        )
        await ensureTerminalVisible(page)
      }
      await enterSleepy()
      const sleeper = await startAgent(page, path.join(testInfo.outputDir, 'sleepy.log'), 'codex')
      await tell(page, sleeper, 'working Sleepy work', 'HOTEL_PROGRAM_REPORTED working')
      const backToHotel = async (): Promise<void> => {
        await page.evaluate(
          (worktree) => window.__store!.getState().setActiveWorktree(worktree),
          main
        )
        await openHotelFromMenu(page)
      }
      await backToHotel()
      const asleep = page.locator(`${HOTEL} [data-hotel-asleep]`)
      await expect.poll(() => residentCount(page)).toBe(2)
      await expect(chip(page, 'Working').locator('b')).toHaveText('2')
      expect(await projectOption(page, 'sleepy')).toBe(1)
      await expect(asleep).toHaveCount(0)

      // Mail across projects, sent by the control with the real Orca CLI to the agent in sleepy: each
      // end's card shows the same live exchange, in its direction, with its content, as stored mail
      // only (never as read or acted on).
      await mail(
        page,
        control,
        sleeper,
        'Cross-project handoff',
        'From the build to the second project.'
      )
      const search = page.getByRole('searchbox', { name: 'Find a resident' })
      const card = page.locator(`${HOTEL} [data-hotel-card]`)
      for (const [agent, inSleepy] of [
        ['claude', false],
        ['codex', true]
      ] as const) {
        await search.fill(agent)
        await expect(page.locator(`${HOTEL} [data-hotel-match-count]`)).toHaveText('Matches: 1')
        await search.press('Enter')
        await expect(card).toContainText(agent)
        // Each end is in its own project.
        const project = expect(card)
        await (inSleepy ? project.toContainText('sleepy') : project.not.toContainText('sleepy'))
        await expect(card.locator('[data-hotel-mail-route]')).toHaveText(/claude → codex/, {
          timeout: 30_000
        })
        await expect(card).toContainText('Cross-project handoff')
        await expect(card).toContainText('From the build to the second project.')
        await expect(card).toContainText('That does not mean it was read or acted on.')
        if (inSleepy) {
          await shot('sleep-00-cross-project-mail.png')
        }
        await card.getByRole('button', { name: 'Close details' }).click()
      }
      await search.fill('')

      // The owner sleeps the workspace from the sidebar. Its agent's process is stopped (checked
      // independently of the app), and the Hotel hides it and counts it rather than showing an
      // unknown resident in its place. The control is untouched.
      const sleeperPid = programPid(sleeper)
      const controlPid = programPid(control)
      expect(isProcessAlive(sleeperPid)).toBe(true)
      expect(isProcessAlive(controlPid)).toBe(true)
      await showHotelAlone(page, false)
      await sleepWorkspaceViaSidebar(page, sleepy!.worktreeId)
      await expect.poll(() => isProcessAlive(sleeperPid), { timeout: 30_000 }).toBe(false)
      expect(isProcessAlive(controlPid)).toBe(true)
      await expect(asleep).toHaveText('1 asleep, hidden', { timeout: 30_000 })
      await expect.poll(() => residentCount(page)).toBe(1)
      await expect(chip(page, 'Working').locator('b')).toHaveText('1')
      await expect(chip(page, 'Unknown').locator('b')).toHaveText('0')
      expect(await projectOption(page, 'sleepy')).toBe(0)
      await shot('sleep-01-slept-workspace-hidden.png')

      // Waking opens the workspace again, but this scripted agent cannot be resumed: nothing there
      // is shown as working until an agent actually runs and reports.
      await showHotelAlone(page, false)
      await activateWorkspaceByClick(page, sleepy!.worktreeId)
      await ensureTerminalVisible(page)
      await backToHotel()
      await expect(chip(page, 'Working').locator('b')).toHaveText('1')
      expect(isProcessAlive(sleeperPid)).toBe(false)
      await enterSleepy()
      const woken = await startAgent(page, path.join(testInfo.outputDir, 'woken.log'), 'codex')
      await tell(page, woken, 'working Back at it', 'HOTEL_PROGRAM_REPORTED working')
      await backToHotel()
      await expect(chip(page, 'Working').locator('b')).toHaveText('2', { timeout: 30_000 })
      expect(await projectOption(page, 'sleepy')).toBe(1)
      // The agent now running there reports in the woken pane, so that pane is no longer asleep.
      expect(await residentCount(page)).toBe(2)
      await expect(asleep).toHaveCount(0)
      await expect(chip(page, 'Unknown').locator('b')).toHaveText('0')
      await shot('sleep-02-woken-agent-back.png')
    } finally {
      await stopCapture()
    }
  })
})
