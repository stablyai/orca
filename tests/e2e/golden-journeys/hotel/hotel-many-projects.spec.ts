// Hotel in the real app with many real projects: 24 folder projects added through Add Project, each
// with a real terminal tab carrying synthetic status rows. Covers Fit with many project lanes,
// dimming without removal, stable desks as projects come and go, keyboard use at crowded scale,
// the OS reduced-motion preference and a frame-time observation.
import path from 'node:path'
import { mkdirSync, writeFileSync } from 'node:fs'
import { expect } from '@stablyai/playwright-test'
import { test } from '../../desktop/electron-fixtures/orca-app'
import { startHiddenRendererFrameCapture } from '../../desktop/electron-fixtures/hidden-renderer-frame-capture'
import {
  ensureTerminalVisible,
  getActiveTabId,
  waitForActiveWorktree,
  waitForSessionReady
} from '../../desktop/renderer-probes/store'
import { waitForActivePanePtyId } from '../../terminal/input/terminal'
import {
  declineThemeOffer,
  evidenceDir,
  chip,
  HOTEL,
  hotelMenuChoices,
  openHotelFromMenu,
  pickHotelMenu,
  quietIsolatedProfile,
  residentCount,
  sizeHiddenWindow,
  storedSeats
} from './hotel-native-drivers'
import { cursorCaption, invisibleTabStops, tabIntoOffice } from './hotel-keyboard'
import {
  addFolderProjects,
  idlePlacements,
  canvasPicturesAcross,
  canvasPixelsChanged,
  keepCanvasPicture,
  observeFrames,
  residentsInView,
  seedProjectResidents
} from './hotel-projects'

const LANES = Array.from({ length: 24 }, (_, i) => `lane-${String(i + 1).padStart(2, '0')}`)

test.describe('Hotel with many projects', () => {
  test('fits every project, dims without removing, and keeps desks as projects come and go', async ({
    electronApp,
    orcaPage: page
  }, testInfo) => {
    // Adds 25 folder projects through Add Project, each with a terminal, and observes 5 s of frames.
    test.setTimeout(300_000)
    const out = evidenceDir(testInfo)
    mkdirSync(testInfo.outputDir, { recursive: true })
    const shot = async (name: string): Promise<void> => {
      await declineThemeOffer(page)
      await page.screenshot({ path: path.join(out, name) })
    }
    await waitForSessionReady(page)
    await waitForActiveWorktree(page)
    await ensureTerminalVisible(page)
    await waitForActivePanePtyId(page)
    const homeTab = (await getActiveTabId(page)) ?? ''
    await quietIsolatedProfile(page)
    await sizeHiddenWindow(electronApp)
    // The OS asks for reduced motion before the Hotel opens; it must start still.
    await page.emulateMedia({ reducedMotion: 'reduce' })
    const stopCapture = await startHiddenRendererFrameCapture(page)
    try {
      const projects = await addFolderProjects(
        page,
        path.join(testInfo.outputDir, 'projects'),
        LANES
      )
      for (const project of projects) {
        await seedProjectResidents(page, project, 4)
      }
      await openHotelFromMenu(page)
      const hotel = page.locator(HOTEL)
      await expect.poll(() => residentCount(page), { timeout: 20_000 }).toBe(96)
      const laneChoices = await hotelMenuChoices(page, 'Project')
      for (const lane of LANES) {
        expect(laneChoices.filter((choice) => choice.includes(lane))).toHaveLength(1)
      }

      // OS reduced motion: the control says so and working residents are drawn still.
      await expect(hotel.getByRole('button', { name: 'Motion: reduced' })).toBeVisible()
      // Every frame across more than two typing flips (260 ms each) holds the same picture.
      const stillFrames = await canvasPicturesAcross(page, 700)
      expect(stillFrames.frames).toBeGreaterThan(10)
      expect(stillFrames.distinct).toBe(1)

      // Fit everyone: all 96 residents of 24 project lanes are inside the view.
      await hotel.getByRole('button', { name: 'Fit everyone' }).click()
      await expect.poll(() => residentsInView(page)).toBe(96)
      await shot('many-01-fit-24-projects.png')
      // Zooming out further stops at the fitting view; nobody leaves it.
      for (let i = 0; i < 6; i += 1) {
        await hotel.getByRole('button', { name: 'Zoom out' }).click()
      }
      await expect.poll(() => residentsInView(page)).toBe(96)

      // Dimming: one project matches; the others stay in the office and in view, drawn dimmed.
      const all = await keepCanvasPicture(page)
      expect(await pickHotelMenu(page, 'Project', 'lane-07')).toBe(true)
      await expect(hotel.locator('[data-hotel-match-count]')).toHaveText('Matches: 4')
      expect(await residentCount(page)).toBe(96)
      await expect.poll(() => residentsInView(page)).toBe(96)
      await shot('many-02-dimmed-one-project.png')
      const lane07 = await keepCanvasPicture(page)
      const chooseAndKeep = async (lane: string) => {
        expect(await pickHotelMenu(page, 'Project', lane)).toBe(true)
        await expect(hotel.locator('[data-hotel-match-count]')).toHaveText('Matches: 4')
        return keepCanvasPicture(page)
      }
      const lane08 = await chooseAndKeep('lane-08')
      const lane20 = await chooseAndKeep('lane-20')
      // Against the unfiltered picture: lane-07's residents are drawn differently whenever another
      // project is chosen and exactly as before when lane-07 is (dimming everyone would leave none),
      // and the 21 projects never chosen are dimmed under every choice.
      expect(await canvasPixelsChanged(page, all, [lane08, lane20], [lane07])).toBeGreaterThan(0)
      expect(await canvasPixelsChanged(page, all, [lane07, lane08, lane20])).toBeGreaterThan(0)
      await pickHotelMenu(page, 'Project', '')
      // No filter: the very same picture as before.
      const cleared = await keepCanvasPicture(page)
      expect(await canvasPixelsChanged(page, all, [cleared])).toBe(0)
      await Promise.all([all, lane07, lane08, lane20, cleared].map((picture) => picture.dispose()))

      // A project arrives: nobody already seated moves.
      const before = await storedSeats(page)
      expect(Object.keys(before)).toHaveLength(96)
      const [extra] = await addFolderProjects(page, path.join(testInfo.outputDir, 'projects'), [
        'lane-25'
      ])
      await seedProjectResidents(page, extra, 4)
      await expect.poll(() => residentCount(page)).toBe(100)
      const grown = await storedSeats(page)
      for (const [key, seat] of Object.entries(before)) {
        expect(grown[key]).toBe(seat)
      }
      // A project's agents leave (its tab closes): everyone else keeps their desk.
      await page.evaluate((tabId) => window.__store!.getState().closeTab(tabId), projects[2]!.tabId)
      await expect.poll(() => residentCount(page)).toBe(96)
      const shrunk = await storedSeats(page)
      for (const [key, seat] of Object.entries(grown)) {
        expect(shrunk[key]).toBe(seat)
      }
      await hotel.getByRole('button', { name: 'Fit everyone' }).click()
      await expect.poll(() => residentsInView(page)).toBe(96)

      // Keyboard at crowded scale: no hidden tab stops, a visible cursor, Enter opens details.
      expect(await invisibleTabStops(page)).toEqual([])
      await tabIntoOffice(page)
      const start = await cursorCaption(page)
      await page.keyboard.press('ArrowRight')
      await expect.poll(() => cursorCaption(page)).not.toBe(start)
      const chosen = (await cursorCaption(page)).split(',')[0]!
      await shot('many-03-keyboard-cursor.png')
      await page.keyboard.press('Enter')
      const card = hotel.locator('[data-hotel-card]')
      await expect(card).toContainText(chosen)
      await card.getByRole('button', { name: 'Close details' }).click()

      // The OS preference lifted: motion resumes, and the frame loop is observed for 5 s.
      await page.emulateMedia({ reducedMotion: 'no-preference' })
      await expect(hotel.getByRole('button', { name: 'Motion: on' })).toBeVisible()
      // The same per-frame check sees the motion, so its stillness above is meaningful.
      await expect
        .poll(async () => (await canvasPicturesAcross(page, 700)).distinct)
        .toBeGreaterThan(1)
      const frames = await observeFrames(page, 5000)
      writeFileSync(
        path.join(out, 'many-frame-observation.json'),
        `${JSON.stringify({ residents: 96, projects: 24, ...frames }, null, 2)}\n`
      )
      expect(frames.frames).toBeGreaterThan(20)
      expect(frames.longestTask).toBeLessThan(500)

      // A second Hotel, in another workspace (one per workspace; Orca has one main window): the
      // same office, the same residents, the same stored desks; reopening reuses each tab.
      const hotelTabs = (): Promise<number> =>
        page.evaluate(
          () =>
            Object.values(window.__store!.getState().unifiedTabsByWorktree)
              .flat()
              .filter((tab) => tab.contentType === 'hotel').length
        )
      const firstWorkspace = await page.evaluate(() => window.__store!.getState().activeWorktreeId)
      const seatsInFirst = await storedSeats(page)
      await page.evaluate((worktreeId) => {
        const state = window.__store!.getState()
        state.setActiveView('terminal')
        state.setActiveWorktree(worktreeId)
      }, projects[0]!.worktreeId)
      await openHotelFromMenu(page)
      expect(await hotelTabs()).toBe(2)
      await expect.poll(() => residentCount(page)).toBe(96)
      expect(await storedSeats(page)).toEqual(seatsInFirst)
      await shot('many-04-second-hotel-other-workspace.png')
      await page.evaluate((worktreeId) => {
        window.__store!.getState().setActiveWorktree(worktreeId!)
      }, firstWorkspace)
      await openHotelFromMenu(page)
      expect(await hotelTabs()).toBe(2)
      await expect.poll(() => residentCount(page)).toBe(96)
      expect(await storedSeats(page)).toEqual(seatsInFirst)

      // 20 idle at once, beyond the 12 amenity seats, on the workspace's live terminal (a finished
      // turn is idle only while its session is open): the rest stroll at their own stations, never
      // parked at desks. Under reduced motion they are placed at once and hold still.
      const home = { name: 'home', repoId: '', worktreeId: firstWorkspace!, tabId: homeTab }
      await seedProjectResidents(page, home, 20, 'done')
      await expect(chip(page, 'Idle').locator('b')).toHaveText('20')
      await page.emulateMedia({ reducedMotion: 'reduce' })
      await expect(hotel.getByRole('button', { name: 'Motion: reduced' })).toBeVisible()
      await expect.poll(() => idlePlacements(page)).toEqual({ amenity: 12, stroll: 8, walking: 0 })
      const stillIdle = await canvasPicturesAcross(page, 700)
      expect(stillIdle.frames).toBeGreaterThan(10)
      expect(stillIdle.distinct).toBe(1)
      await shot('many-05-idle-overflow-strolling.png')
      // With motion, strollers move on within their own station, each on its own period.
      await page.emulateMedia({ reducedMotion: 'no-preference' })
      await expect(hotel.getByRole('button', { name: 'Motion: on' })).toBeVisible()
      await expect
        .poll(async () => (await idlePlacements(page)).walking, { timeout: 15_000 })
        .toBeGreaterThan(0)
      // A stroller's new state reads at once, wherever it is on its way back to its desk.
      await seedProjectResidents(page, home, 1, 'waiting')
      await expect(chip(page, 'Needs you').locator('b')).toHaveText('1')
      await expect(chip(page, 'Idle').locator('b')).toHaveText('19')
      await shot('many-06-idle-to-needs-you-in-motion.png')
    } finally {
      await stopCapture()
    }
  })
})
