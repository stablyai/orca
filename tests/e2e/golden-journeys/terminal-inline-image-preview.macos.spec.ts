import { writeFileSync } from 'node:fs'
import { expect, type Page } from '@stablyai/playwright-test'
import { quotePosixShell } from '../../../src/shared/shell/launch/shell-argument-quoting'
import { test } from '../desktop/electron-fixtures/orca-app'
import { ensureTerminalVisible, waitForSessionReady } from '../desktop/renderer-probes/store'
import { waitForActivePanePtyId, focusActiveTerminalInput } from '../terminal/input/terminal'
import {
  execInTerminal,
  splitActiveTerminalPane,
  waitForActiveTerminalManager,
  waitForPaneCount,
  waitForTerminalOutput
} from '../terminal/layout/terminal-pane-operations'

const png =
  'iVBORw0KGgoAAAANSUhEUgAAAGAAAAAkCAIAAAD5M6gVAAAAW0lEQVR4nO3QMQ0AIAADMGzwYgNTeMUCQpCxHU2qoOOtXWWeW2XERwQJEiSoSHxEkCBBgooIEiRIkCBBggQJKhEfESRIkKAiggQJEiRIkCBBgkrERwQJEiSoyAfmMqTArwoxywAAAABJRU5ErkJggg=='
const pixel = { red: 228, green: 34, blue: 59 }
const previewName = 'Preview inline image'
const marker = 'ORCA_SYNTHETIC_IMAGE_READY'

test.skip(process.platform !== 'darwin', 'macOS terminal image preview verification')
test.use({ launchEnv: { ORCA_BACKGROUND_LAUNCH: '1' } })

async function getCellPoint(page: Page, column: number, row: number, paneIndex?: number) {
  return page.evaluate(
    ({ column, row, paneIndex }) => {
      const state = window.__store!.getState()
      const manager = window.__paneManagers!.get(state.activeTabId!)
      const pane =
        paneIndex === undefined ? manager?.getActivePane() : manager?.getPanes()[paneIndex]
      if (!pane) {
        throw new Error('Terminal pane not mounted')
      }
      const screen = pane.terminal.element!.querySelector('.xterm-screen')!
      const rect = screen.getBoundingClientRect()
      return {
        x: rect.left + ((column + 0.5) * rect.width) / pane.terminal.cols,
        y: rect.top + ((row + 0.5) * rect.height) / pane.terminal.rows
      }
    },
    { column, row, paneIndex }
  )
}

async function showMenuAt(page: Page, point: { x: number; y: number }) {
  await page.mouse.click(point.x, point.y, { button: 'right' })
  await expect(page.getByRole('menu')).toBeVisible()
}

async function checkFocus(page: Page) {
  return page.evaluate(() => {
    const state = window.__store!.getState()
    const pane = window.__paneManagers!.get(state.activeTabId!)?.getActivePane()
    return (
      pane?.terminal.element?.querySelector('.xterm-helper-textarea') === document.activeElement
    )
  })
}

for (const acceleration of ['off', 'on'] as const) {
  test(`macOS terminal image preview, zoom, focus and isolation (${acceleration})`, async ({
    orcaPage: page,
    electronApp
  }, testInfo) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    await waitForSessionReady(page)
    await ensureTerminalVisible(page)
    await waitForActiveTerminalManager(page)
    await page.evaluate(async (acceleration) => {
      await window.__store!.getState().updateSettings({
        terminalInlineImages: true,
        uiLanguage: 'en',
        terminalRightClickToPaste: false,
        terminalGpuAcceleration: acceleration
      })
    }, acceleration)
    // Synthetic raster; no user's files, session history, clipboard, or account.
    const payload = `\x1b[2J\x1b[H\x1b_Ga=T,f=100,q=2,c=18,r=6;${png}\x1b\\\x1b[9;1H${marker}\r\n`
    const file = testInfo.outputPath('orca-validation-image.bin')
    writeFileSync(file, payload)
    const ptyId = await waitForActivePanePtyId(page)
    await execInTerminal(page, ptyId, `PS1='orca-validation> '; cat ${quotePosixShell(file)}`)
    await waitForTerminalOutput(page, marker, 30_000)

    // Wait for real decoded raster pixels (not just the escape sequence/marker).
    await expect
      .poll(
        async () =>
          page.evaluate(({ red, green, blue }) => {
            const state = window.__store!.getState()
            const pane = window.__paneManagers!.get(state.activeTabId!)?.getActivePane()
            return Array.from(
              pane?.terminal.element?.querySelectorAll<HTMLCanvasElement>(
                'canvas[class*="xterm-image-layer"]'
              ) ?? []
            ).some((canvas) => {
              const ctx = canvas.getContext('2d')
              if (!ctx || !canvas.width || !canvas.height) {
                return false
              }
              const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data
              for (let i = 0; i < data.length; i += 4) {
                if (
                  Math.abs(data[i] - red) < 3 &&
                  Math.abs(data[i + 1] - green) < 3 &&
                  Math.abs(data[i + 2] - blue) < 3 &&
                  data[i + 3] > 245
                ) {
                  return true
                }
              }
              return false
            })
          }, pixel),
        { timeout: 30_000 }
      )
      .toBeTruthy()

    const actualWebgl = await page.evaluate(() => {
      const state = window.__store!.getState()
      const manager = window.__paneManagers!.get(state.activeTabId!)
      const pane = manager?.getActivePane()
      return !!(pane && manager?.hasWebglRenderer(pane.id))
    })
    const facts = await electronApp.evaluate(({ app }) => ({
      electron: process.versions.electron,
      platform: process.platform,
      arch: process.arch,
      version: app.getVersion()
    }))
    expect(actualWebgl).toBe(acceleration === 'on')
    console.log(JSON.stringify({ ...facts, acceleration, actualWebgl }))

    await page.screenshot({ animations: 'disabled', path: testInfo.outputPath('01-terminal.png') })
    await focusActiveTerminalInput(page)
    await showMenuAt(page, await getCellPoint(page, 3, 2))
    const menuItem = page.getByRole('menuitem', { name: previewName })
    await expect(menuItem).toBeVisible()
    await page.screenshot({
      animations: 'disabled',
      path: testInfo.outputPath('02-context-menu.png')
    })
    await menuItem.click()
    const dialog = page.getByRole('dialog', { name: 'Terminal image' })
    await expect(dialog).toBeVisible()
    const image = dialog.locator('img').first()
    await expect(image).toBeVisible()
    const source = await image.getAttribute('src')
    expect(source).toMatch(/^blob:/)
    expect(await page.evaluate(async (url) => (await fetch(url!)).ok, source)).toBe(true)
    const dimensions = await image.evaluate((img: HTMLImageElement) => ({
      width: img.naturalWidth,
      height: img.naturalHeight
    }))
    expect(dimensions.width).toBeGreaterThan(0)
    expect(dimensions.height).toBeGreaterThan(0)
    await page.screenshot({ animations: 'disabled', path: testInfo.outputPath('03-preview.png') })

    const zoom = dialog.getByRole('button', { name: /^(Zoom in|放大)$/ })
    const before = await image.boundingBox()
    await expect(zoom).toBeEnabled()
    await zoom.click()
    await expect
      .poll(async () => (await image.boundingBox())?.width ?? 0)
      .toBeGreaterThan(before!.width)
    await page.screenshot({ animations: 'disabled', path: testInfo.outputPath('04-zoom.png') })
    const enlarged = await image.boundingBox()
    const zoomOut = dialog.getByRole('button', { name: /^(Zoom out|缩小)$/ })
    await expect(zoomOut).toBeEnabled()
    await zoomOut.click()
    await expect
      .poll(async () => (await image.boundingBox())?.width ?? Infinity)
      .toBeLessThan(enlarged!.width)
    // Re-enlarge then fit; compare against the original displayed size.
    await zoom.click()
    const fit = dialog.getByRole('button', { name: /^(Fit to screen|适应屏幕)$/ })
    await expect(fit).toBeEnabled()
    await fit.click()
    await expect
      .poll(async () => Math.abs(((await image.boundingBox())?.width ?? 0) - before!.width))
      .toBeLessThan(1)
    await page.screenshot({ animations: 'disabled', path: testInfo.outputPath('05-fit.png') })

    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await expect.poll(() => checkFocus(page)).toBe(true)
    // The closed viewer must no longer retain its temporary object URL.
    await expect
      .poll(() =>
        page.evaluate(async (url) => {
          try {
            await fetch(url!)
            return false
          } catch {
            return true
          }
        }, source)
      )
      .toBe(true)

    // The explicit close button also restores the original terminal focus.
    await showMenuAt(page, await getCellPoint(page, 3, 2))
    await menuItem.click()
    await expect(dialog).toBeVisible()
    await dialog.getByRole('button', { name: /^(Close|关闭)$/ }).click()
    await expect(dialog).toHaveCount(0)
    await expect.poll(() => checkFocus(page)).toBe(true)

    // Text/blank cells must not offer the image action.
    await showMenuAt(page, await getCellPoint(page, 3, 12))
    await expect(menuItem).toHaveCount(0)
    await page.keyboard.press('Escape')
    await splitActiveTerminalPane(page, 'horizontal')
    await waitForPaneCount(page, 2)
    await expect.poll(() => waitForActivePanePtyId(page)).not.toBe(ptyId)
    await showMenuAt(page, await getCellPoint(page, 3, 2))
    await expect(menuItem).toHaveCount(0)
    // Use a cell left of the previous menu's anchor so the next right-click reaches xterm.
    await showMenuAt(page, await getCellPoint(page, 1, 2, 0))
    await expect(menuItem).toBeVisible()
    await page.keyboard.press('Escape')
  })
}
