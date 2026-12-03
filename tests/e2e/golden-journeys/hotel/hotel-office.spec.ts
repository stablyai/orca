// Hotel in the real app: an isolated profile, a hidden window captured over CDP, real terminals whose
// programs report status with OSC 7501 and send real orchestration mail with the Orca CLI.
import path from 'node:path'
import { mkdirSync } from 'node:fs'
import { expect } from '@stablyai/playwright-test'
import { test } from '../../desktop/electron-fixtures/orca-app'
import { startHiddenRendererFrameCapture } from '../../desktop/electron-fixtures/hidden-renderer-frame-capture'
import {
  ensureTerminalVisible,
  getActiveTabId,
  getActiveTabType,
  waitForActiveWorktree,
  waitForSessionReady
} from '../../desktop/renderer-probes/store'
import { createTerminalTabFromMenu } from '../../terminal/layout/terminal-tab-menu'
import {
  chip,
  declineThemeOffer,
  evidenceDir,
  HOTEL,
  mail,
  mailLiveEverywhere,
  openHotelFromMenu,
  quietIsolatedProfile,
  residentCount,
  selectBySearch,
  sizeHiddenWindow,
  startAgent,
  storedSeats,
  tell
} from './hotel-native-drivers'

test.describe('Hotel', () => {
  test('shows real terminal agents, live mail and attention truthfully', async ({
    electronApp,
    orcaPage
  }, testInfo) => {
    // Two scripted agents and five CLI mails, each awaited up to 20 s.
    test.setTimeout(180_000)
    const out = evidenceDir(testInfo)
    mkdirSync(testInfo.outputDir, { recursive: true })
    const shot = (name: string): Promise<Buffer> =>
      orcaPage.screenshot({ path: path.join(out, name) })
    await waitForSessionReady(orcaPage)
    await waitForActiveWorktree(orcaPage)
    await ensureTerminalVisible(orcaPage)
    await quietIsolatedProfile(orcaPage)
    await sizeHiddenWindow(electronApp)
    const stopCapture = await startHiddenRendererFrameCapture(orcaPage)
    try {
      const parser = await startAgent(
        orcaPage,
        path.join(testInfo.outputDir, 'agent-parser.log'),
        'claude-code'
      )
      await tell(orcaPage, parser, 'working Refactor the parser', 'HOTEL_PROGRAM_REPORTED working')
      await createTerminalTabFromMenu(orcaPage)
      const tests = await startAgent(
        orcaPage,
        path.join(testInfo.outputDir, 'agent-tests.log'),
        'codex'
      )
      await tell(
        orcaPage,
        tests,
        'working Write the migration tests',
        'HOTEL_PROGRAM_REPORTED working'
      )

      // Mail stored before the Hotel subscribes is never shown.
      await mail(orcaPage, parser, tests, 'Sent before the Hotel opened', 'old news')

      await openHotelFromMenu(orcaPage)
      // Mail stored before this computer's stream is live is history; the burst waits for it.
      await mailLiveEverywhere(orcaPage)
      await expect(chip(orcaPage, 'Working')).toHaveText(/Working\s*2/)
      await expect(chip(orcaPage, 'Needs you')).toHaveText(/Needs you\s*0/)
      await declineThemeOffer(orcaPage)
      await shot('real-01-two-working.png')
      console.log(`[hotel] residents: ${await residentCount(orcaPage)}`)

      // A burst of real mail: one exchange, counted per message, with real content.
      await mail(
        orcaPage,
        parser,
        tests,
        'Parser API changed',
        'parse() now returns a Result; update callers.'
      )
      await mail(
        orcaPage,
        parser,
        tests,
        'Fixtures moved',
        'Fixtures live under tests/fixtures/parser now.'
      )
      await mail(
        orcaPage,
        parser,
        tests,
        'Ready for tests',
        'Branch is pushed; please run the suite.'
      )
      await selectBySearch(orcaPage, 'claude')
      const card = orcaPage.locator(`${HOTEL} [data-hotel-card]`)
      await expect(card.locator('[data-hotel-mail-route]')).toHaveText(/×3/)
      await expect(card).toContainText('Parser API changed')
      await expect(card).toContainText('parse() now returns a Result')
      await expect(card).toContainText('does not mean it was read')
      await expect(card).not.toContainText('Sent before the Hotel opened')
      await declineThemeOffer(orcaPage)
      await shot('real-02-mail-burst-card.png')

      // Exchanges expire and are not replayed.
      await expect(card.locator('[data-hotel-card-mail]')).toHaveCount(0, { timeout: 20_000 })

      // Needs you: located from the toolbar, explained in words.
      await tell(orcaPage, tests, 'blocked permission', 'HOTEL_PROGRAM_REPORTED blocked')
      await expect(chip(orcaPage, 'Needs you')).toHaveText(/Needs you\s*1/)
      await orcaPage.getByRole('button', { name: /Find who needs you \(1\)/ }).click()
      await expect(card).toContainText('Waiting for your answer or approval.')
      await declineThemeOffer(orcaPage)
      await shot('real-03-needs-you-located.png')

      // Open conversation goes to the existing terminal; it never creates a tab.
      const tabCount = await orcaPage.locator('[data-testid="sortable-tab"]').count()
      await card.getByRole('button', { name: 'Open conversation' }).click()
      await expect.poll(() => getActiveTabType(orcaPage)).toBe('terminal')
      await expect.poll(() => getActiveTabId(orcaPage)).toBe(tests.tabId)
      await expect(orcaPage.locator('[data-testid="sortable-tab"]')).toHaveCount(tabCount)
      await expect(orcaPage.locator(HOTEL)).toHaveCount(0)
      // The existing terminal is what shows: that tab's own terminal screen is visible.
      const surface = orcaPage.locator(`[data-terminal-tab-id="${tests.tabId}"]`)
      await expect(surface.locator('.xterm-screen').first()).toBeVisible()

      // While hidden the Hotel observes nothing; on return it shows the present, no backlog.
      await mail(orcaPage, parser, tests, 'Sent while the Hotel was hidden', 'should never appear')
      await tell(orcaPage, tests, 'done', 'HOTEL_PROGRAM_REPORTED done')
      await orcaPage.locator('[data-testid="sortable-tab"][data-tab-title="Hotel"]').click()
      await expect(orcaPage.locator(HOTEL)).toBeVisible()
      // The tab strip highlights the Hotel, and only the Hotel, as the shown tab.
      const highlighted = orcaPage.locator('[data-testid="sortable-tab"][data-active="true"]')
      await expect(highlighted).toHaveCount(1)
      await expect(highlighted).toHaveAttribute('data-tab-title', 'Hotel')
      await expect(chip(orcaPage, 'Needs you')).toHaveText(/Needs you\s*0/)
      await expect(chip(orcaPage, 'Idle')).toHaveText(/Idle\s*1/)
      await selectBySearch(orcaPage, 'claude')
      await expect(card.locator('[data-hotel-card-mail]')).toHaveCount(0)
      // A fresh message on the same route arrives once the stream has moved past the hidden one;
      // only then does the hidden one's absence show it is never replayed.
      await mailLiveEverywhere(orcaPage)
      await mail(orcaPage, parser, tests, 'Back on the same route', 'live after the return')
      await expect(card.locator('[data-hotel-mail-route]')).toHaveText(/^claude → codex$/, {
        timeout: 20_000
      })
      await expect(card.locator('[data-hotel-mail-message]')).toHaveCount(1)
      await expect(card).toContainText('live after the return')
      await expect(orcaPage.locator(HOTEL)).not.toContainText('Sent while the Hotel was hidden')
      await declineThemeOffer(orcaPage)
      await shot('real-04-after-return-current-truth.png')

      // Reduced motion is one click and says so.
      const motion = orcaPage.getByRole('button', { name: /^Motion:/ })
      await motion.click()
      await expect(motion).toHaveAttribute('aria-pressed', 'true')
      await expect(motion).toHaveText('Motion: reduced')

      // Desks survive closing and reopening the tab.
      await expect
        .poll(async () => Object.keys(await storedSeats(orcaPage)).length, { timeout: 15_000 })
        .toBe(2)
      const seats = await storedSeats(orcaPage)
      await orcaPage.getByRole('button', { name: 'Close tab Hotel', exact: true }).click()
      await expect(orcaPage.locator(HOTEL)).toHaveCount(0)
      await openHotelFromMenu(orcaPage)
      await expect(chip(orcaPage, 'Working')).toHaveText(/Working\s*1/)
      expect(await storedSeats(orcaPage)).toEqual(seats)
      await declineThemeOffer(orcaPage)
      await shot('real-05-reopened-same-desks.png')
    } finally {
      await stopCapture()
    }
  })
})
