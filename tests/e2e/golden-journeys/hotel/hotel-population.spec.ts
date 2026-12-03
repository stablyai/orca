// Hotel in the real app with a synthetic crowd: 100+ residents seeded through the store's own agent
// status action onto a real terminal tab, plus two real scripted agents for mail and lifecycle.
// Synthetic means the status rows are invented; the tab, inventory, Hotel and mail are the real app.
import path from 'node:path'
import { mkdirSync, writeFileSync } from 'node:fs'
import { expect } from '@stablyai/playwright-test'
import { test } from '../../desktop/electron-fixtures/orca-app'
import { startHiddenRendererFrameCapture } from '../../desktop/electron-fixtures/hidden-renderer-frame-capture'
import {
  ensureTerminalVisible,
  waitForActiveWorktree,
  waitForSessionReady
} from '../../desktop/renderer-probes/store'
import { createTerminalTabFromMenu } from '../../terminal/layout/terminal-tab-menu'
import {
  chip,
  declineThemeOffer,
  evidenceDir,
  expectHotelMenuHighlight,
  HOTEL,
  mail,
  closeHotelMenu,
  hotelMenuChoices,
  hotelMenuSettled,
  openHotelFromMenu,
  openHotelMenu,
  pickHotelMenu,
  quietIsolatedProfile,
  residentCount,
  sizeHiddenWindow,
  startAgent,
  storedSeats,
  tell
} from './hotel-native-drivers'
import { seedSyntheticCrowd, settleSyntheticChild } from './hotel-synthetic-crowd'
import { cursorCaption, invisibleTabStops, tabIntoOffice, wheelToEndShows } from './hotel-keyboard'
import { observeFrames } from './hotel-projects'

test.describe('Hotel with a synthetic crowd', () => {
  test('shows 100+ residents with subagents truthfully and every control works', async ({
    electronApp,
    orcaPage: page
  }, testInfo) => {
    // Seeds 100+ residents, runs two scripted agents with mail and observes 5 s of frames.
    test.setTimeout(240_000)
    const out = evidenceDir(testInfo)
    mkdirSync(testInfo.outputDir, { recursive: true })
    const shot = (name: string): Promise<Buffer> => page.screenshot({ path: path.join(out, name) })
    await waitForSessionReady(page)
    await waitForActiveWorktree(page)
    await ensureTerminalVisible(page)
    await quietIsolatedProfile(page)
    await sizeHiddenWindow(electronApp)
    const stopCapture = await startHiddenRendererFrameCapture(page)
    try {
      const lead = await startAgent(page, path.join(testInfo.outputDir, 'lead.log'), 'claude-code')
      await tell(page, lead, 'working Lead the crowd', 'HOTEL_PROGRAM_REPORTED working')
      await seedSyntheticCrowd(page, lead.tabId)
      await createTerminalTabFromMenu(page)
      const worker = await startAgent(page, path.join(testInfo.outputDir, 'worker.log'), 'codex')
      await tell(page, worker, 'working Follow the lead', 'HOTEL_PROGRAM_REPORTED working')

      await openHotelFromMenu(page)
      const hotel = page.locator(HOTEL)
      // 40 working sessions with 2 agent children each, 5 special sessions, 1 stale child, 2 real.
      await expect.poll(() => residentCount(page), { timeout: 20_000 }).toBe(128)
      await expect(chip(page, 'Waiting externally').locator('b')).toHaveText('1')
      await expect(chip(page, 'Needs you').locator('b')).toHaveText('1')
      await expect(chip(page, 'Unknown').locator('b')).toHaveText('2')
      await expect(chip(page, 'Idle').locator('b')).toHaveText('1')
      // Frame-time observation for the full crowd with motion on (5 s, hidden renderer).
      const frames = await observeFrames(page, 5000)
      writeFileSync(
        path.join(out, 'crowd-frame-observation.json'),
        `${JSON.stringify({ residents: 128, agentSubagents: 81, ...frames }, null, 2)}\n`
      )
      expect(frames.frames).toBeGreaterThan(20)
      expect(frames.longestTask).toBeLessThan(500)
      // Motion off so frames are still and pixel comparisons are fair.
      await hotel.getByRole('button', { name: 'Motion: on' }).click()
      await declineThemeOffer(page)
      await shot('native-01-crowd-fit.png')

      const search = page.getByRole('searchbox', { name: 'Find a resident' })
      const matchCount = hotel.locator('[data-hotel-match-count]')
      const card = hotel.locator('[data-hotel-card]')
      // A command child is not a resident; a genuine agent child is.
      await search.fill('npm test')
      await expect(matchCount).toHaveText('Matches: 0')
      await search.fill('reviewer of Agent 07')
      await expect(matchCount).toHaveText('Matches: 1')
      await search.press('Enter')
      await expect(card).toContainText('Working')
      await expect(card).toContainText('Agent 07')
      // A named session shows its task from the card's own task.
      await search.fill('Task 07')
      await expect(matchCount).toHaveText('Matches: 1')
      await search.press('Enter')
      await expect(card).toContainText('Task 07: fix the flaky test')
      // Duplicate panes of one Orca session are one resident.
      await search.fill('Twin')
      await expect(matchCount).toHaveText('Matches: 1')
      await search.press('Enter')
      await expect(card).toContainText('2 panes')
      // A stale parent whose host cannot observe children: both unknown, the child kept.
      await search.fill('Quiet')
      await expect(matchCount).toHaveText('Matches: 2')
      await search.fill('scout of Quiet')
      await search.press('Enter')
      await expect(card).toContainText('Unknown')
      // Background wait (lead done, its command still running) is waiting on something else.
      await search.fill('Waiter')
      await search.press('Enter')
      await expect(card).toContainText('Waiting externally')
      await declineThemeOffer(page)
      await shot('native-02-crowd-card.png')

      // Child completion: a settled child leaves; nobody else moves.
      const seatsBefore = await storedSeats(page)
      await settleSyntheticChild(page, lead.tabId, 0, 'reviewer')
      await expect.poll(() => residentCount(page)).toBe(127)
      // Exactly the settled child is gone; its sibling stays.
      await search.fill('reviewer of Agent 00')
      await expect(matchCount).toHaveText('Matches: 0')
      await search.fill('tester of Agent 00')
      await expect(matchCount).toHaveText('Matches: 1')
      await search.fill('')
      // Every desk remembered before is unchanged (the departed child's is remembered too).
      const seatsAfter = await storedSeats(page)
      for (const [key, seat] of Object.entries(seatsBefore)) {
        expect(seatsAfter[key]).toBe(seat)
      }

      // Dimming filter: one project is chosen and the count says how many match.
      await search.fill('')
      await card.getByRole('button', { name: 'Close details' }).click()
      const [, firstProject] = await hotelMenuChoices(page, 'Project')
      expect(await pickHotelMenu(page, 'Project', firstProject ?? '')).toBe(true)
      await expect(matchCount).toHaveText('Matches: 127')
      await pickHotelMenu(page, 'Project', '')
      expect(await hotelMenuChoices(page, 'Computer')).toContain('This computer')
      // The menus open in the Hotel's own style and work from the keyboard alone.
      const everyone = await residentCount(page)
      const computerMenu = hotel.getByRole('combobox', { name: 'Computer' })
      await computerMenu.focus()
      await page.keyboard.press('Enter')
      await expect(page.locator(`${HOTEL} [data-hotel-menus]`).getByRole('listbox')).toBeVisible()
      await hotelMenuSettled(page)
      await shot('native-06-open-computer-menu.png')
      await page.keyboard.press('ArrowDown')
      await expectHotelMenuHighlight(page, 'This computer')
      await page.keyboard.press('Enter')
      await expect(computerMenu).toHaveText('This computer')
      await expect(matchCount).toHaveText(`Matches: ${everyone}`)
      await pickHotelMenu(page, 'Computer', '')
      const projectMenu = hotel.getByRole('combobox', { name: 'Project' })
      await projectMenu.focus()
      await page.keyboard.press('Enter')
      await expect(page.locator(`${HOTEL} [data-hotel-menus]`).getByRole('listbox')).toBeVisible()
      await hotelMenuSettled(page)
      await shot('native-07-open-project-menu.png')
      await page.keyboard.press('ArrowDown')
      await expectHotelMenuHighlight(page, firstProject ?? '')
      await page.keyboard.press('Enter')
      await expect(projectMenu).toHaveText(firstProject ?? '')
      await expect(matchCount).toHaveText('Matches: 127')
      await pickHotelMenu(page, 'Project', '')

      // Fit, zoom and pan change the view; Fit restores it exactly.
      const canvas = hotel.locator('[data-hotel-office-canvas]')
      await hotel.getByRole('button', { name: 'Fit everyone' }).click()
      const fitted = await canvas.screenshot()
      await hotel.getByRole('button', { name: 'Zoom in' }).click()
      expect((await canvas.screenshot()).equals(fitted)).toBe(false)
      await hotel.getByRole('button', { name: 'Fit everyone' }).click()
      await expect.poll(async () => (await canvas.screenshot()).equals(fitted)).toBe(true)
      const box = await canvas.boundingBox()
      if (box) {
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
        await page.mouse.down()
        await page.mouse.move(box.x + box.width / 2 + 120, box.y + box.height / 2 + 40, {
          steps: 6
        })
        await page.mouse.up()
      }
      expect((await canvas.screenshot()).equals(fitted)).toBe(false)

      // Close zoom, by keyboard alone: Tab reaches the office, arrows move a visible cursor from
      // resident to resident (the view follows), and Enter opens the one it is on.
      for (let i = 0; i < 8; i += 1) {
        await hotel.getByRole('button', { name: 'Zoom in' }).click()
      }
      expect(await invisibleTabStops(page)).toEqual([])
      await tabIntoOffice(page)
      let previous = await cursorCaption(page)
      const visited = new Set([previous])
      for (let i = 0; i < 6; i += 1) {
        await page.keyboard.press(i % 2 === 0 ? 'ArrowRight' : 'ArrowDown')
        await expect.poll(() => cursorCaption(page)).not.toBe(previous)
        previous = await cursorCaption(page)
        visited.add(previous)
      }
      expect(visited.size).toBeGreaterThan(3)
      const chosen = (await cursorCaption(page)).split(',')[0]
      await page.keyboard.press('Enter')
      await expect(card).toBeVisible()
      await expect(card).toContainText(chosen)
      await declineThemeOffer(page)
      await shot('native-03-close-zoom-keyboard.png')
      await card.getByRole('button', { name: 'Close details' }).click()
      await hotel.getByRole('button', { name: 'Fit everyone' }).click()

      // Live mail: the bubble is a real button; inspecting shows content and truncation honestly,
      // and every retained body can be read to its end in a bounded scrolling box.
      await mail(page, lead, worker, 'Parser plan', 'Split the tokenizer first.')
      await mail(page, lead, worker, 'Long notes', 'START {y*3880} NEAR-THE-RETAINED-END {z*200}')
      const lines = Array.from({ length: 11 }, (_, i) => `Step ${i + 1} of the plan.`)
      await mail(page, lead, worker, 'Twelve lines', `${lines.join('\\n')}\\nLAST-LINE-TWELVE`)
      const bubble = hotel.getByRole('button', { name: /^Mail from .+ to .+, 3 seen$/ })
      await expect(bubble).toBeVisible({ timeout: 15_000 })
      await bubble.click()
      const exchangeCard = hotel.getByRole('complementary', { name: 'Live mail details' })
      await expect(exchangeCard).toContainText('Parser plan')
      await expect(exchangeCard).toContainText('Split the tokenizer first.')
      await expect(exchangeCard).toContainText('Shortened to the first 4000 characters.')
      await expect(exchangeCard).toContainText('does not mean it was read')
      const longBody = exchangeCard.getByRole('region', { name: 'Message text: Long notes' })
      const twelveBody = exchangeCard.getByRole('region', { name: 'Message text: Twelve lines' })
      // Both are taller than their box: a three-line clamp would have hidden their ends.
      for (const body of [longBody, twelveBody]) {
        expect(await body.evaluate((element) => element.scrollHeight > element.clientHeight)).toBe(
          true
        )
      }
      expect(await wheelToEndShows(page, longBody, 'NEAR-THE-RETAINED-END')).toBe(true)
      expect(await wheelToEndShows(page, twelveBody, 'LAST-LINE-TWELVE')).toBe(true)
      expect(await invisibleTabStops(page)).toEqual([])
      await declineThemeOffer(page)
      await shot('native-04-mail-body-scrolled.png')
      await exchangeCard.getByRole('button', { name: 'Close details' }).click()

      // Open idle versus ended: a finished turn in a live terminal is idle; once the program has
      // exited it is no longer claimed present and idle.
      await tell(page, worker, 'done', 'HOTEL_PROGRAM_REPORTED done')
      await expect(chip(page, 'Idle').locator('b')).toHaveText('2')
      await search.fill('codex')
      await expect(matchCount).toHaveText('Matches: 1')
      await tell(page, worker, 'quit', 'HOTEL_PROGRAM_EXITED')
      await expect(chip(page, 'Idle').locator('b')).toHaveText('1', { timeout: 20_000 })
      // It left the office, not just its idle count: nobody by its identity remains.
      await expect(matchCount).toHaveText('Matches: 0')
      await search.fill('')

      // A narrow pane (a small window with the right panel open) keeps the toolbar, sources and
      // cards inside the tab.
      await electronApp.evaluate(({ BrowserWindow }) => {
        for (const window of BrowserWindow.getAllWindows()) {
          window.setContentSize(760, 900)
        }
      })
      await page.evaluate(() => window.__store!.getState().setRightSidebarOpen(true))
      await search.fill('Task 12')
      await search.press('Enter')
      await expect(card).toBeVisible()
      const overflow = await page.evaluate(() => {
        const root = document.querySelector('[data-hotel-root]')
        const toolbar = document.querySelector('[data-hotel-toolbar]')
        const detail = document.querySelector('[data-hotel-card]')
        const rootBox = root?.getBoundingClientRect()
        const cardBox = detail?.getBoundingClientRect()
        return rootBox && toolbar && cardBox
          ? {
              toolbar: toolbar.scrollWidth - toolbar.clientWidth,
              card: Math.max(rootBox.left - cardBox.left, cardBox.right - rootBox.right)
            }
          : null
      })
      // Every measured element exists; none sticks out past either side.
      expect(overflow).not.toBeNull()
      expect(overflow!.toolbar).toBeLessThanOrEqual(0)
      expect(overflow!.card).toBeLessThanOrEqual(0)
      await declineThemeOffer(page)
      await shot('native-05-narrow.png')
      await card.getByRole('button', { name: 'Close details' }).click()
      await openHotelMenu(page, 'Project')
      const menuOverflow = await page.evaluate(() => {
        const root = document.querySelector('[data-hotel-root]')?.getBoundingClientRect()
        const menu = document.querySelector('[data-hotel-menus] [role="listbox"]')
        const box = menu?.getBoundingClientRect()
        return root && box ? Math.max(root.left - box.left, box.right - root.right) : null
      })
      expect(menuOverflow).not.toBeNull()
      expect(menuOverflow!).toBeLessThanOrEqual(0)
      await shot('native-08-narrow-open-project-menu.png')
      await closeHotelMenu(page)
    } finally {
      await stopCapture()
    }
  })
})
