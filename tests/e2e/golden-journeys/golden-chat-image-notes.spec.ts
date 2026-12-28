import { copyFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  expect,
  type ElectronApplication,
  type Locator,
  type Page
} from '@stablyai/playwright-test'
import { test } from '../desktop/electron-fixtures/orca-app'
import {
  ensureTerminalVisible,
  waitForActiveWorktree,
  waitForSessionReady
} from '../desktop/renderer-probes/store'
import {
  activateGoldenWorktree,
  cleanupGoldenWorktree,
  createGoldenWorktree
} from './golden-source-control'
import { installClaudeStubForGolden } from './multi-window/multi-window-bot-golden-setup'

const SLOW = { timeout: 30_000 }
const VIDEO = 'short-video.webm'

const stubRoot = mkdtempSync(path.join(os.tmpdir(), 'orca-image-notes-e2e-'))
const stub = installClaudeStubForGolden(stubRoot)
/** The last marked picture put in a message, kept by `watchImageSaves`. */
const markedPicture = path.join(stubRoot, 'marked.png')

test.use({
  orcaAppExtraEnv: { PATH: `${stub.binDir}${path.delimiter}${process.env.PATH ?? ''}` }
})

test.afterAll(() => rmSync(stubRoot, { recursive: true, force: true }))

async function openClaudeChat(page: Page): Promise<Locator> {
  await page.evaluate(async (claude) => {
    await window.__store?.getState().updateSettings({
      nativeChatProviders: { claude: true, codex: true },
      defaultTuiAgent: 'claude',
      claudeCodeThemeSyncOffer: 'settled',
      agentCmdOverrides: { claude }
    })
  }, stub.wrapperPath)
  await page.getByRole('button', { name: 'New tab', exact: true }).last().click({ force: true })
  const claudeItem = page.getByRole('menuitem', { name: /^Claude(?:\s|$)/i }).first()
  await expect(claudeItem).toBeVisible(SLOW)
  await claudeItem.click({ force: true })
  const chat = page.locator('[data-native-chat-root="true"]').last()
  await expect(chat.getByRole('textbox')).toBeVisible(SLOW)
  return chat
}

/** Pastes a drawn picture through a real paste event, without touching the system clipboard. */
async function pastePicture(page: Page, size = { width: 1200, height: 760 }): Promise<void> {
  await page.evaluate(async ({ width, height }) => {
    const canvas = new OffscreenCanvas(width, height)
    const context = canvas.getContext('2d')!
    context.fillStyle = '#dbeafe'
    context.fillRect(0, 0, width, height)
    const blob = await canvas.convertToBlob({ type: 'image/png' })
    const clipboardData = new DataTransfer()
    clipboardData.items.add(new File([blob], 'image.png', { type: 'image/png' }))
    document.activeElement!.dispatchEvent(
      new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true })
    )
  }, size)
}

/** Keeps a copy of each marked picture as it is saved, lets `refuseImageSaves` fail a save, and holds
 *  one while ORCA_E2E_HOLD_IMAGE_SAVES is set, until `notes-test:save-on`. */
async function watchImageSaves(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ ipcMain }, copy) => {
    const channel = 'clipboard:saveImageAsTempFile'
    type InvokeHandler = (event: Electron.IpcMainInvokeEvent, ...args: unknown[]) => unknown
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Electron stores ipcMain.handle callbacks in _invokeHandlers on ipcMain.
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, InvokeHandler> })
      ._invokeHandlers
    const save = handlers.get(channel)!
    const { writeFileSync } = process.getBuiltinModule('node:fs')
    ipcMain.removeHandler(channel)
    ipcMain.handle(channel, async (event, ...args: unknown[]) => {
      if (process.env.ORCA_E2E_REFUSE_IMAGE_SAVES) {
        throw new Error('Refused by the notes test')
      }
      if (process.env.ORCA_E2E_HOLD_IMAGE_SAVES) {
        await new Promise<void>((resolve) => ipcMain.once('notes-test:save-on', () => resolve()))
      }
      const [given] = args
      if (given && typeof given === 'object' && 'png' in given && given.png instanceof Uint8Array) {
        writeFileSync(copy, given.png)
      }
      return save(event, ...args)
    })
  }, markedPicture)
}

/** Fails every image save until allowed again, as a full disk would. */
async function refuseImageSaves(app: ElectronApplication, refuse: boolean): Promise<void> {
  await app.evaluate((_electron, on) => {
    if (on) {
      process.env.ORCA_E2E_REFUSE_IMAGE_SAVES = '1'
    } else {
      delete process.env.ORCA_E2E_REFUSE_IMAGE_SAVES
    }
  }, refuse)
}

/** The open notes viewer: its parts, and a click that starts a new, empty note. */
function notesViewer(page: Page) {
  const viewer = page.getByRole('dialog')
  const picture = viewer.locator('[data-native-chat-note-layer]')
  const newNote = viewer.getByRole('textbox', { name: 'New note' })
  const button = (name: string): Locator => viewer.getByRole('button', { name, exact: true })
  return {
    viewer,
    picture,
    newNote,
    button,
    row: (number: number, text: string): Locator => button(`Edit note ${number}: ${text}`),
    pin: async (x: number, y: number): Promise<void> => {
      await expect(picture).toBeVisible(SLOW)
      const box = (await picture.boundingBox())!
      await picture.click({ position: { x: box.width * x, y: box.height * y } })
      await expect(newNote).toBeFocused()
      await expect(newNote).toHaveValue('')
    }
  }
}

test('@golden half-typed image notes survive every way out of a note and reach the message', async ({
  electronApp,
  orcaPage: page
}) => {
  // One launch walks every way out of a note, which took 96 of the default 120 seconds in CI.
  test.setTimeout(240_000)
  await waitForSessionReady(page)
  await waitForActiveWorktree(page)
  await ensureTerminalVisible(page)
  const chat = await openClaudeChat(page)
  const messageBox = chat.getByRole('textbox')
  await messageBox.click()
  await pastePicture(page)
  await chat.getByRole('button', { name: /View image/ }).click(SLOW)

  const { viewer, picture, newNote, button, row: listed, pin } = notesViewer(page)
  // A saved note's number on the picture, which says its words.
  const row = (number: number, text: string): Locator =>
    picture.getByRole('button', { name: `Note ${number}: ${text}`, exact: true })
  await button('Annotate').click(SLOW)
  await pin(0.2, 0.2)
  await page.keyboard.type('First')
  await expect(button('Close and add notes to message')).toBeVisible()

  // A new spot.
  await pin(0.2, 0.6)
  await page.keyboard.type('Second')
  await expect(row(1, 'First')).toBeVisible()

  // Another note's pin.
  await row(1, 'First').click()
  await expect(row(2, 'Second')).toBeVisible()
  await expect(viewer.getByRole('textbox', { name: 'Note 1' })).toHaveValue('First')
  await page.keyboard.type(' changed')

  // The check mark.
  await button('Save note').click()
  await expect(row(1, 'First changed')).toBeVisible()

  // Opened only to read, a note closes unchanged with the check mark or Enter.
  const reading = viewer.getByRole('textbox', { name: 'Note 1', exact: true })
  await row(1, 'First changed').click()
  await button('Save note').click()
  await expect(reading).toBeHidden()
  await row(1, 'First changed').click()
  await expect(reading).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(reading).toBeHidden()
  // Focus is on its number, without its words opening over the picture.
  await expect(row(1, 'First changed')).toBeFocused()
  await expect(viewer.getByText('First changed', { exact: true })).toBeHidden()
  await expect(row(1, 'First changed')).toBeVisible()

  // A saved note's trash, and Undo brings it back with the words just typed.
  await row(2, 'Second').click()
  await page.keyboard.type(' edited')
  const second = viewer.getByRole('group', { name: 'Note 2', exact: true })
  await second.getByRole('button', { name: 'Remove note 2', exact: true }).click()
  await expect(row(2, 'Second')).toBeHidden()
  await button('Undo').click()
  await expect(row(2, 'Second edited')).toBeVisible()

  // Esc closes only the note.
  await pin(0.665, 0.5)
  await page.keyboard.type('Third')
  await page.keyboard.press('Escape')
  await expect(row(3, 'Third')).toBeVisible()
  await expect(newNote).toBeHidden()

  // A new note's trash discards it, and Undo brings its words back.
  await pin(0.2, 0.4)
  await page.keyboard.type('Fourth')
  await button('Discard note 4').click()
  await expect(newNote).toBeHidden()
  await expect(row(4, 'Fourth')).toBeHidden()
  await button('Undo').click()
  await expect(row(4, 'Fourth')).toBeVisible()

  // Pointed at, a number shows its words beside it, until the pointer leaves.
  await row(1, 'First changed').hover()
  await expect(viewer.getByText('First changed', { exact: true })).toBeInViewport({ ratio: 1 })
  await expect(row(1, 'First changed')).toHaveClass(/ring-media-note-selected/)
  const words = (await viewer.getByText('First changed', { exact: true }).boundingBox())!
  const number = (await row(1, 'First changed').boundingBox())!
  const done = (await button('Done').boundingBox())!
  expect(words.x).toBeGreaterThan(number.x + number.width)
  expect(words.x - number.x - number.width).toBeLessThan(30)
  expect(words.y + words.height).toBeLessThan(done.y)
  await button('Done').hover()
  await expect(viewer.getByText('First changed', { exact: true })).toBeHidden()
  await expect(row(1, 'First changed')).not.toHaveClass(/ring-media-note-selected/)

  // The list opens from the toolbar, and gives way to the note picked in it.
  await button('Show notes (4)').click()
  await listed(4, 'Fourth').click()
  await expect(listed(4, 'Fourth')).toBeHidden()
  await expect(viewer.getByRole('textbox', { name: 'Note 4' })).toBeFocused()
  // Its trash is the one way to remove it, and Undo the way back.
  await button('Remove note 4').click()
  await expect(row(4, 'Fourth')).toBeHidden()
  await button('Undo').click()
  await expect(row(4, 'Fourth')).toBeVisible()

  // Zoomed in, a note picked in the list comes into view, wide and narrow.
  // The third sits where it is in view beside the list, but not once the list has closed.
  const stage = viewer.locator('[data-native-chat-media-viewport]')
  for (const width of [1280, 480]) {
    await page.setViewportSize({ width, height: 800 })
    for (const [number, text] of [
      [1, 'First changed'],
      [3, 'Third']
    ] as const) {
      await stage.focus()
      await page.keyboard.press('0')
      for (let step = 0; step < 6; step += 1) {
        await page.keyboard.press('+')
      }
      await button('Show notes (4)').click()
      await listed(number, text).click()
      await expect(listed(number, text)).toBeHidden()
      await expect(row(number, text)).toBeInViewport({ ratio: 1 })
      await page.keyboard.press('Enter')
    }
  }
  await page.setViewportSize({ width: 1280, height: 800 })
  await stage.focus()
  await page.keyboard.press('0')

  // Opening the list keeps the words being typed, and the picture where it is.
  await pin(0.4, 0.4)
  await page.keyboard.type('Fifth')
  const before = (await picture.boundingBox())!
  await button('Show notes (4)').click()
  await expect(listed(5, 'Fifth')).toBeVisible()
  expect(await picture.boundingBox()).toEqual(before)
  // Focus starts on the first row; the first click on the picture only closes the list.
  await expect(listed(1, 'First changed')).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(listed(2, 'Second edited')).toBeFocused()
  await picture.click({ position: { x: 5, y: before.height - 5 } })
  await expect(listed(5, 'Fifth')).toBeHidden()
  await expect(newNote).toBeHidden()

  // Done puts every note in the message, the open one too.
  await pin(0.6, 0.4)
  await page.keyboard.type('Sixth')
  await button('Done').click()
  await expect(viewer).toBeHidden(SLOW)
  for (const [index, text] of [
    'First changed',
    'Second edited',
    'Third',
    'Fourth',
    'Fifth',
    'Sixth'
  ].entries()) {
    await expect(messageBox).toContainText(`${index + 1}. ${text}`)
  }

  const images = chat.getByRole('button', { name: /View image/ })
  const attached = await images.count()
  await messageBox.click()
  await pastePicture(page, { width: 700, height: 1600 })
  await expect(images).toHaveCount(attached + 1, SLOW)

  // Close can't save the marked image: Discard asks once, and Esc and Keep leave the note.
  await watchImageSaves(electronApp)
  await refuseImageSaves(electronApp, true)
  await images.last().click(SLOW)
  await button('Annotate').click(SLOW)
  // Narrow, with a tall picture, the message's buttons are fully in view.
  await page.setViewportSize({ width: 480, height: 800 })
  await expect(viewer.getByText('Done', { exact: true })).toBeVisible()
  await pin(0.2, 0.2)
  await page.keyboard.type('Seventh')
  await button('Done').click()
  const discard = button('Discard')
  await expect(button('Copy notes')).toBeInViewport({ ratio: 1, ...SLOW })
  await expect(discard).toBeInViewport({ ratio: 1 })
  const keep = button('Keep')
  await discard.click(SLOW)
  await expect(viewer.getByText('Discard your notes?')).toBeVisible()
  await expect(keep).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(keep).toBeHidden()
  await expect(discard).toBeFocused()
  await discard.click()
  await keep.click()
  await expect(keep).toBeHidden()
  await expect(newNote).toHaveValue('Seventh')
  await discard.click()
  await expect(keep).toBeVisible()
  await discard.click()
  await expect(viewer).toBeHidden()
  await expect(messageBox).not.toContainText('Seventh')

  // Closed again once saving works, the notes reach the message.
  await page.setViewportSize({ width: 1280, height: 800 })
  await images.last().click(SLOW)
  await button('Annotate').click(SLOW)
  await pin(0.2, 0.2)
  await page.keyboard.type('Eighth')
  await page.keyboard.press('Enter')

  // Beside a tall picture, the box never lies over the list: the list gives way to it.
  await button('Show notes (1)').click()
  await listed(7, 'Eighth').click()
  await expect(listed(7, 'Eighth')).toBeHidden()
  const seventh = viewer.getByRole('group', { name: 'Note 7', exact: true })
  await expect(seventh).toBeInViewport({ ratio: 1 })

  // Two notes on nearly one spot: neither number covers the other, and both can be clicked.
  await pin(0.2, 0.21)
  await page.keyboard.type('Ninth')
  await page.keyboard.press('Enter')
  const upper = (await row(7, 'Eighth').boundingBox())!
  const lower = (await row(8, 'Ninth').boundingBox())!
  expect(Math.hypot(upper.x - lower.x, upper.y - lower.y)).toBeGreaterThanOrEqual(upper.height)
  await row(7, 'Eighth').click()
  await expect(seventh).toBeVisible()
  await page.keyboard.press('Enter')

  // A note can be made inside another one's box.
  const area = (await picture.boundingBox())!
  await page.mouse.move(area.x + area.width * 0.3, area.y + area.height * 0.4)
  await page.mouse.down()
  await page.mouse.move(area.x + area.width * 0.8, area.y + area.height * 0.8, { steps: 5 })
  await page.mouse.up()
  await expect(newNote).toBeFocused()
  await page.keyboard.type('Around')
  await page.keyboard.press('Enter')
  await pin(0.55, 0.6)
  await page.keyboard.type('Inside')
  await button('Done').click()
  await expect(discard).toBeVisible(SLOW)
  await refuseImageSaves(electronApp, false)
  await button('Done').click()
  await expect(viewer).toBeHidden(SLOW)
  for (const text of ['Eighth', 'Ninth', 'Around', 'Inside']) {
    await expect(messageBox).toContainText(text)
  }
})

test('@golden notes fit tiny, very long and crowded pictures', async ({
  electronApp,
  orcaPage: page
}, testInfo) => {
  // Three pictures and the list, wide and narrow, in one launch: 2.4 minutes in CI.
  test.setTimeout(240_000)
  await waitForSessionReady(page)
  await waitForActiveWorktree(page)
  await ensureTerminalVisible(page)
  await page.setViewportSize({ width: 1280, height: 800 })
  const chat = await openClaudeChat(page)
  const messageBox = chat.getByRole('textbox')
  const images = chat.getByRole('button', { name: /View image/ })
  await watchImageSaves(electronApp)
  const { viewer, picture, button, pin } = notesViewer(page)
  const number = (text: string): Locator => picture.getByRole('button', { name: `: ${text}` })
  const boxOf = async (locator: Locator) => (await locator.boundingBox())!
  const annotate = async (size: { width: number; height: number }): Promise<void> => {
    const attached = await images.count()
    await messageBox.click()
    await pastePicture(page, size)
    await expect(images).toHaveCount(attached + 1, SLOW)
    await images.last().click(SLOW)
    await button('Annotate').click(SLOW)
    await expect(picture).toBeVisible(SLOW)
  }
  const note = async (x: number, y: number, text: string): Promise<void> => {
    await pin(x, y)
    await page.keyboard.type(text)
    await page.keyboard.press('Enter')
    await expect(number(text)).toBeFocused()
  }

  const listed = (text: string): Locator => viewer.getByRole('button', { name: `: ${text}` }).last()
  const list = viewer.getByRole('region', { name: 'Notes', exact: true })
  const openedBy = viewer.locator('[aria-expanded]')
  // Wide and narrow: the button, Shift+C and Esc open and close the list, and a row opens its note.
  const checkList = async (count: number, last: string): Promise<void> => {
    for (const width of [1280, 480]) {
      await page.setViewportSize({ width, height: 800 })
      await button(`Show notes (${count})`).click()
      await expect(list).toBeInViewport({ ratio: 1 })
      await openedBy.click()
      await expect(list).toBeHidden()
      await page.keyboard.press('Shift+C')
      await expect(list).toBeVisible()
      await page.keyboard.press('Shift+C')
      await expect(list).toBeHidden()
      await openedBy.click()
      await expect(list).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(list).toBeHidden()
      await openedBy.click()
      await listed(last).click()
      await expect(list).toBeHidden()
      await expect(viewer.getByRole('textbox')).toHaveValue(last)
      await page.keyboard.press('Enter')
    }
    await page.setViewportSize({ width: 1280, height: 800 })
  }

  // Tiny: it starts enlarged, its number leaves most of it free, and the agent gets it large too.
  await annotate({ width: 24, height: 24 })
  await expect.poll(async () => (await boxOf(picture)).width).toBeGreaterThan(150)
  await note(0.5, 0.5, 'Tiny')
  const icon = await boxOf(picture)
  const badge = await boxOf(number('Tiny'))
  expect(badge.width * badge.height).toBeLessThan((icon.width * icon.height) / 10)
  await checkList(1, 'Tiny')
  await button('Done').click()
  await expect(viewer).toBeHidden(SLOW)
  // A PNG says its width in the bytes from 16.
  expect(readFileSync(markedPicture).readUInt32BE(16)).toBeGreaterThanOrEqual(240)

  // Very long: it starts readable, from its top, and Fit shows all of it.
  await annotate({ width: 300, height: 6000 })
  await expect.poll(async () => (await boxOf(picture)).width).toBeGreaterThan(250)
  expect((await boxOf(picture)).y).toBeGreaterThan(20)
  await viewer.getByRole('button', { name: /Fit$/ }).click()
  await expect(picture).toBeInViewport({ ratio: 1 })
  await button('Done').click()
  await expect(viewer).toBeHidden(SLOW)

  // Crowded: one pushed aside is dragged away, the others stay, and all of them open.
  await annotate({ width: 1200, height: 760 })
  await note(0.4, 0.4, 'One')
  await note(0.4, 0.42, 'Two')
  await note(0.4, 0.44, 'Three')
  const from = await boxOf(number('One'))
  await page.mouse.move(from.x + 10, from.y + 10)
  await page.mouse.down()
  await page.mouse.move(from.x + 210, from.y + 110, { steps: 8 })
  await page.mouse.up()
  const dropped = await boxOf(number('One'))
  expect(dropped.x - from.x).toBeGreaterThan(150)
  expect(dropped.y - from.y).toBeGreaterThan(60)
  for (const text of ['One', 'Two', 'Three']) {
    await number(text).click()
    await expect(viewer.getByRole('textbox')).toHaveValue(text)
    await page.keyboard.press('Enter')
    await expect(number(text)).toBeFocused()
  }

  // From the number just closed, plus zooms and an arrow pans; the note stays on its spot.
  const spot = async () => {
    const [mark, all] = [await boxOf(number('Three')), await boxOf(picture)]
    return { left: all.x, width: all.width, x: mark.x - all.x, y: mark.y - all.y }
  }
  const fitted = await spot()
  await page.keyboard.press('+')
  await page.keyboard.press('+')
  await page.keyboard.press('+')
  await expect.poll(async () => (await spot()).width).toBeGreaterThan(fitted.width * 1.5)
  const zoomed = await spot()
  await page.keyboard.press('ArrowRight')
  await expect.poll(async () => (await spot()).left).toBeLessThan(zoomed.left - 20)
  const panned = await spot()
  expect(Math.abs(panned.x - zoomed.x)).toBeLessThan(2)
  expect(Math.abs(panned.y - zoomed.y)).toBeLessThan(2)
  await page.keyboard.press('0')

  // However the list closes, the picture's keys work right after it.
  const plusZooms = async (): Promise<void> => {
    await expect(list).toBeHidden()
    const { width } = await boxOf(picture)
    await page.keyboard.press('+')
    await expect.poll(async () => (await boxOf(picture)).width).toBeGreaterThan(width * 1.1)
    await page.keyboard.press('0')
  }
  const closed = await boxOf(openedBy)
  await openedBy.click()
  expect((await boxOf(openedBy)).x).toBeCloseTo(closed.x, 0)
  await page.keyboard.press('Shift+C')
  await plusZooms()
  await openedBy.click()
  await picture.click({ position: { x: 5, y: 5 } })
  await plusZooms()

  // Many: the card keeps its size, and its rows scroll inside it.
  for (let extra = 1; extra <= 9; extra += 1) {
    await note(extra / 10, 0.85, `More ${extra}`)
  }
  await button('Show notes (12)').click()
  expect((await boxOf(list)).height).toBeLessThan(300)
  const scrolls = await list.evaluate((card) =>
    [card, ...card.querySelectorAll('*')].some(
      (part) =>
        part.scrollHeight > part.clientHeight + 1 && getComputedStyle(part).overflowY === 'auto'
    )
  )
  expect(scrolls).toBe(true)
  await page.keyboard.press('Escape')
  await checkList(12, 'More 9')

  // While the notes are being added, a number can't be dragged.
  await electronApp.evaluate(() => {
    process.env.ORCA_E2E_HOLD_IMAGE_SAVES = '1'
  })
  await button('Done').click()
  const saving = (): Promise<number> =>
    electronApp.evaluate(({ ipcMain }) => ipcMain.listenerCount('notes-test:save-on'))
  await expect.poll(saving, SLOW).toBe(1)
  const still = await boxOf(number('More 5'))
  await page.mouse.move(still.x + 10, still.y + 10)
  await page.mouse.down()
  await page.mouse.move(still.x + 90, still.y - 60, { steps: 5 })
  expect(await boxOf(number('More 5'))).toEqual(still)
  await page.mouse.up()
  await electronApp.evaluate(({ ipcMain }) => {
    delete process.env.ORCA_E2E_HOLD_IMAGE_SAVES
    ipcMain.emit('notes-test:save-on')
  })
  await expect(viewer).toBeHidden(SLOW)
  await testInfo.attach('crowded-notes.png', { path: markedPicture, contentType: 'image/png' })
})

test('@golden half-typed video notes survive seek and play', async ({
  orcaPage: page,
  testRepoPath,
  registerPostElectronShutdownCleanup
}) => {
  const fixture = createGoldenWorktree(testRepoPath, 'video-notes')
  registerPostElectronShutdownCleanup(async () => cleanupGoldenWorktree(testRepoPath, fixture))
  copyFileSync(
    path.join(process.cwd(), 'tests', 'e2e', 'fixtures', VIDEO),
    path.join(fixture.worktreePath, VIDEO)
  )
  await waitForSessionReady(page)
  await activateGoldenWorktree(page, testRepoPath, fixture.worktreePath)
  await page.evaluate(() => {
    const state = window.__store?.getState()
    state?.setRightSidebarTab('source-control')
    state?.setRightSidebarOpen(true)
  })
  await page.getByRole('button', { name: 'Explorer' }).click()
  await page
    .locator('[data-orca-explorer-shell] [data-file-explorer-row]')
    .filter({ has: page.getByText(VIDEO, { exact: true }) })
    .click(SLOW)
  await page
    .locator('[data-orca-media-viewer]')
    .getByRole('button', { name: 'Annotate', exact: true })
    .click(SLOW)

  const { viewer, newNote, button, row, pin } = notesViewer(page)
  await pin(0.3, 0.3)
  await page.keyboard.type('Before seek')
  const position = viewer.getByRole('slider', { name: 'Position' })
  const before = await position.inputValue()
  await position.press('ArrowRight')
  await expect(position).not.toHaveValue(before)
  await button('Show notes (1)').click()
  await expect(row(1, 'Before seek')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(row(1, 'Before seek')).toBeHidden()
  await expect(newNote).toBeHidden()

  await pin(0.6, 0.3)
  await page.keyboard.type('Before play')
  await button('Play').click()
  await expect(button('Pause')).toBeVisible()
  // Pinned while it plays, a note starts on the frame it stopped at.
  await pin(0.8, 0.6)
  await page.keyboard.type('While playing')
  await button('Show notes (2)').click()
  await expect(row(3, 'While playing')).toBeVisible()
  await expect(row(2, 'Before play')).toBeVisible()
  await expect(newNote).toBeHidden()
})

test('@golden the notes list is never in a frame read from a chat video', async ({
  electronApp,
  orcaPage: page,
  testRepoPath,
  registerPostElectronShutdownCleanup
}) => {
  const fixture = createGoldenWorktree(testRepoPath, 'chat-video')
  registerPostElectronShutdownCleanup(async () => cleanupGoldenWorktree(testRepoPath, fixture))
  copyFileSync(
    path.join(process.cwd(), 'tests', 'e2e', 'fixtures', VIDEO),
    path.join(fixture.worktreePath, VIDEO)
  )
  await waitForSessionReady(page)
  await activateGoldenWorktree(page, testRepoPath, fixture.worktreePath)
  await ensureTerminalVisible(page)
  const chat = await openClaudeChat(page)
  await chat.getByRole('textbox').click()
  await page.keyboard.type(`reply: Here is [the clip](${VIDEO})`)
  await chat.getByRole('button', { name: 'Send', exact: true }).click()
  // One link in what was sent, one in the reply. With the modifier it opens without its menu.
  const clips = chat.getByText('the clip', { exact: true })
  await expect(clips).toHaveCount(2, SLOW)
  await clips.last().click({ modifiers: ['ControlOrMeta'] })

  await watchImageSaves(electronApp)
  // A never-shown Linux window can paint once a second, too slow to read a frame; subscribed, it keeps painting.
  const appWindow = await electronApp.browserWindow(page)
  await appWindow.evaluate((win) => win.webContents.beginFrameSubscription(() => {}))
  const { viewer, picture, newNote, button, pin } = notesViewer(page)
  const list = viewer.getByRole('region', { name: 'Notes', exact: true })
  const openedBy = viewer.locator('[aria-expanded]')
  await button('Annotate').click(SLOW)
  await pin(0.3, 0.3)
  await page.keyboard.type('First')
  await page.keyboard.press('Enter')
  await expect(openedBy).toBeVisible()

  // The next frame is held while it is read, and the list asked for meanwhile, by button and key.
  await electronApp.evaluate(({ ipcMain }) => {
    const channel = 'nativeChat:captureFrame'
    type InvokeHandler = (event: Electron.IpcMainInvokeEvent, ...args: unknown[]) => unknown
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Electron stores ipcMain.handle callbacks in _invokeHandlers on ipcMain.
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, InvokeHandler> })
      ._invokeHandlers
    const read = handlers.get(channel)!
    ipcMain.removeHandler(channel)
    ipcMain.handle(channel, async (event, ...args: unknown[]) => {
      await new Promise<void>((resolve) => ipcMain.once('notes-test:read-on', () => resolve()))
      return read(event, ...args)
    })
  })
  const held = (): Promise<number> =>
    electronApp.evaluate(({ ipcMain }) => ipcMain.listenerCount('notes-test:read-on'))
  await button('Play').click()
  await expect(button('Pause')).toBeVisible()
  await picture.click({ position: { x: 200, y: 150 } })
  await expect.poll(held, SLOW).toBe(1)
  // Checked after each: together they would open and close it.
  await openedBy.click()
  await expect(list).toBeHidden()
  await page.keyboard.press('Shift+C')
  await expect(list).toBeHidden()
  await electronApp.evaluate(({ ipcMain }) => void ipcMain.emit('notes-test:read-on'))
  await expect(newNote).toBeFocused(SLOW)
  await page.keyboard.type('Second')
  await page.keyboard.press('Enter')

  // Read and written, the list opens again.
  await openedBy.click()
  await expect(list).toBeVisible()
  await page.keyboard.press('Escape')
  await button('Save & return to chat').click()
  await expect(viewer).toBeHidden(SLOW)
  // The clip is plain blue: white is only in the number's edge and digit, never a card's worth.
  const white = await page.evaluate(async (base64) => {
    const bytes = Uint8Array.from(atob(base64), (character) => character.charCodeAt(0))
    const frame = await createImageBitmap(new Blob([bytes], { type: 'image/png' }))
    const canvas = new OffscreenCanvas(frame.width, frame.height)
    const context = canvas.getContext('2d')!
    context.drawImage(frame, 0, 0)
    const { data } = context.getImageData(0, 0, frame.width, frame.height)
    let count = 0
    for (let at = 0; at < data.length; at += 4) {
      count += data[at]! > 235 && data[at + 1]! > 235 && data[at + 2]! > 235 ? 1 : 0
    }
    return count / (data.length / 4)
  }, readFileSync(markedPicture).toString('base64'))
  expect(white).toBeLessThan(0.02)
})
