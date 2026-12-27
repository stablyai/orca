import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, type Page } from '@stablyai/playwright-test'
import { test as base } from '../desktop/electron-fixtures/orca-app'
import { installClaudeStubForGolden } from './multi-window/multi-window-bot-golden-setup'

const LEVELS = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent']
const LEVEL_COUNTS = { 'demo-seven': 7, 'demo-six': 6, 'demo-five': 5 }
type DemoModel = keyof typeof LEVEL_COUNTS

const test = base.extend<{ stub: ReturnType<typeof installClaudeStubForGolden> }>({
  // oxlint-disable-next-line no-empty-pattern -- Playwright fixture callbacks require object destructuring here.
  stub: async ({}, provideFixture) => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'orca-effort-slider-e2e-'))
    const stub = installClaudeStubForGolden(root)
    const models = Object.entries(LEVEL_COUNTS).map(([value, count]) => ({
      value,
      displayName: value,
      supportsEffort: true,
      supportedEffortLevels: LEVELS.slice(0, count),
      supportsFastMode: true
    }))
    writeFileSync(`${stub.launchLogPath}.models.json`, JSON.stringify(models))
    await provideFixture(stub)
    rmSync(root, { recursive: true, force: true })
  },
  launchEnv: async ({ stub }, provideFixture) => {
    const pathKey = Object.keys(process.env).find((key) => key.toLowerCase() === 'path') ?? 'PATH'
    await provideFixture({
      [pathKey]: `${stub.binDir}${path.delimiter}${process.env[pathKey] ?? ''}`
    })
  }
})

const SLIDER = '[data-option-id="effort"] [role="slider"]'

/** Reads the spots now or, given a level count, on every frame from the next click until 400ms after that list shows. */
function readSpots(untilLevelCount: number | null): Promise<Record<string, number>[]> {
  const slider = () => document.querySelector('[data-option-id="effort"] [role="slider"]')
  // A control missing on any frame reads as NaN, which fails the comparison.
  const box = (element: Element | null) =>
    element?.getBoundingClientRect() ?? { left: Number.NaN, width: Number.NaN }
  const read = () => {
    const thumb = box(document.querySelector('[data-effort-thumb]'))
    const fast = box(document.querySelector('[data-option-id="fastMode"] button'))
    return {
      thumbLeft: thumb.left,
      thumbWidth: thumb.width,
      trackLeft: box(slider()).left,
      fastLeft: fast.left,
      fastWidth: fast.width
    }
  }
  if (untilLevelCount === null) {
    return Promise.resolve([read()])
  }
  return new Promise((resolve) => {
    const start = () => {
      const samples: ReturnType<typeof read>[] = []
      let shownAt = 0
      const sample = () => {
        samples.push(read())
        if (!shownAt && slider()?.getAttribute('aria-valuemax') === String(untilLevelCount - 1)) {
          shownAt = performance.now()
        }
        if (shownAt && performance.now() - shownAt > 400) {
          resolve(samples)
        } else {
          requestAnimationFrame(sample)
        }
      }
      sample()
    }
    document.addEventListener('click', start, { capture: true, once: true })
  })
}

async function animationsDone(page: Page): Promise<void> {
  await page.locator(SLIDER).evaluate(async (slider) => {
    const popover = slider.closest('[data-radix-popper-content-wrapper]') ?? slider
    const finite = popover
      .getAnimations({ subtree: true })
      .filter((item) => item.effect?.getComputedTiming().endTime !== Infinity)
    await Promise.allSettled(finite.map((item) => item.finished))
  })
}

async function settle(page: Page, level: string): Promise<void> {
  const index = String(LEVELS.indexOf(level))
  await expect(page.locator(SLIDER)).toHaveAttribute('aria-valuenow', index)
  await expect(page.locator('[data-busy="true"]')).toHaveCount(0)
  await animationsDone(page)
}

async function switchModelsAt(page: Page, level: string): Promise<void> {
  await settle(page, level)
  for (const model of ['demo-six', 'demo-five', 'demo-seven'] satisfies DemoModel[]) {
    const [before] = await page.evaluate(readSpots, null)
    const watching = page.evaluate(readSpots, LEVEL_COUNTS[model])
    await page.locator(`[cmdk-item][data-value="${model}"]`).click()
    const samples = await watching
    expect(samples.length, 'enough frames to catch a 180ms slide').toBeGreaterThan(10)
    await settle(page, level)
    samples.push(...(await page.evaluate(readSpots, null)))
    for (const [spot, value] of Object.entries(before)) {
      const drift = Math.max(...samples.map((sample) => Math.abs(sample[spot] - value)))
      expect(drift, `${spot} moved on ${level} -> ${model}`).toBeLessThanOrEqual(1)
    }
  }
}

async function stopCentre(page: Page, level: string): Promise<[number, number]> {
  const box = await page.locator(`[data-effort-stop="${level}"]`).boundingBox()
  if (!box) {
    throw new Error(`No ${level} stop on the slider`)
  }
  return [box.x + box.width / 2, box.y + box.height / 2]
}

test('Effort slider and Fast stay put when switching between models', async ({
  electronApp,
  orcaPage: page,
  stub
}) => {
  // A hidden window otherwise paints about once a second, too rarely to see a slide.
  const appWindow = await electronApp.browserWindow(page)
  await appWindow.evaluate((win) => win.webContents.setBackgroundThrottling(false))
  await page.evaluate(async (wrapperPath) => {
    const state = window.__store!.getState()
    await state.updateSettings({
      nativeChatProviders: { claude: true },
      defaultTuiAgent: 'claude',
      claudeCodeThemeSyncOffer: 'settled',
      checkAgentCliUpdates: false,
      agentCmdOverrides: { claude: wrapperPath }
    })
    state.setSidebarOpen(false)
    state.setRightSidebarOpen(false)
  }, stub.wrapperPath)
  await page.getByRole('button', { name: 'New tab', exact: true }).last().click()
  await page
    .getByRole('menuitem', { name: /^Claude(?:\s|$)/i })
    .first()
    .click({ timeout: 30_000 })
  const chat = page.locator('[data-native-chat-root="true"]').last()
  await chat.getByRole('textbox').click({ timeout: 30_000 })
  await page.keyboard.type('hello')
  await chat.getByRole('button', { name: 'Send', exact: true }).click()
  await expect(chat.getByText('Stub reply.').first()).toBeVisible({ timeout: 30_000 })

  const picker = chat
    .locator('button[aria-haspopup="dialog"]')
    .filter({ has: page.locator('[data-composer-label]') })
  const slider = page.locator(SLIDER)
  await picker.click()
  await page.locator('[cmdk-item][data-value="demo-seven"]').click({ timeout: 30_000 })
  await expect(slider).toHaveAttribute('aria-valuemax', '6')
  await page.keyboard.press('Escape')

  const trackWidths: number[] = []
  for (const width of [1280, 380]) {
    await page.setViewportSize({ width, height: 800 })
    await picker.click()
    await expect(slider).toBeVisible()
    await animationsDone(page)
    trackWidths.push((await slider.boundingBox())?.width ?? 0)

    await page.mouse.click(...(await stopCentre(page, 'medium')))
    await switchModelsAt(page, 'medium')

    await page.mouse.move(...(await stopCentre(page, 'medium')))
    await page.mouse.down()
    await page.mouse.move(...(await stopCentre(page, 'max')), { steps: 8 })
    await page.mouse.up()
    await switchModelsAt(page, 'max')

    await slider.press('ArrowLeft')
    await switchModelsAt(page, 'xhigh')

    await page.keyboard.press('Escape')
    await expect(slider).toBeHidden()
  }
  expect(trackWidths[1], 'the narrow window shortens the track').toBeLessThan(trackWidths[0] - 10)
})
