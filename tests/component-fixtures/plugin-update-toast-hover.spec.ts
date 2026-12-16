import { expect, test, type Page } from '@playwright/test'

// The plugin update toast must not move while hovered. A toast the toaster measured before its lazy
// body rendered dropped toward the status bar on hover. Real pointer, cold page, motion on, and the
// narrowest main window, where the toaster switches to its narrow layout.
test.use({ viewport: { width: 600, height: 480 }, reducedMotion: 'no-preference' })

type CardFrame = { top: number; height: number }

declare global {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- Window needs declaration merging.
  interface Window {
    /** Frames recorded by sampleCard in the fixture page. */
    __cardFrames?: CardFrame[]
    __cardSampling?: boolean
  }
}

const CARD = '[data-sonner-toast] .shadow-notice'
const TOLERANCE = 0.5
// A cold fixture page compiles on first load; give it longer than the default expect timeout.
const LOAD_TIMEOUT = 30_000
// Sonner's transform/height transition is 400ms; sample a little past it.
const TRANSITION_MS = 600

async function openScene(page: Page, theme: string): Promise<void> {
  await page.goto(
    `/fixtures.html?id=plugins/review/PluginUpdateReview:toastHoverStacked&theme=${theme}`
  )
  await expect(page.locator('html')).toHaveAttribute('data-fixture-state', 'ready', {
    timeout: LOAD_TIMEOUT
  })
  await expect(page.locator(CARD)).toBeVisible({ timeout: LOAD_TIMEOUT })
  await expect(page.locator('[data-sonner-toast]')).toHaveCount(2)
  // Past the enter transition and late content: the card holds still across a transition's length.
  await expect
    .poll(
      async () => {
        const first = await page.locator(CARD).boundingBox()
        await page.waitForTimeout(TRANSITION_MS)
        const second = await page.locator(CARD).boundingBox()
        return first?.y === second?.y && first?.height === second?.height
      },
      { timeout: LOAD_TIMEOUT }
    )
    .toBe(true)
}

/** The card's top and height on every animation frame while `move` runs and the stack settles. */
async function sampleCard(
  page: Page,
  move: () => Promise<void>,
  expanded: boolean
): Promise<CardFrame[]> {
  await page.evaluate((selector) => {
    const frames: CardFrame[] = []
    window.__cardFrames = frames
    window.__cardSampling = true
    const tick = (): void => {
      const card = document.querySelector(selector)?.getBoundingClientRect()
      if (card) {
        frames.push({ top: card.top, height: card.height })
      }
      if (window.__cardSampling) {
        requestAnimationFrame(tick)
      }
    }
    tick()
  }, CARD)
  await move()
  await expect(page.locator(`[data-sonner-toast][data-expanded="${!expanded}"]`)).toHaveCount(0)
  await page.waitForTimeout(TRANSITION_MS)
  return page.evaluate(() => {
    window.__cardSampling = false
    return window.__cardFrames ?? []
  })
}

for (const theme of ['dark', 'light'] as const) {
  test(`${theme}: with a toast behind it, the card stays put through hover and leave`, async ({
    page
  }) => {
    await openScene(page, theme)
    await page.mouse.move(5, 5)
    const rest = await page.locator(CARD).boundingBox()
    if (!rest) {
      throw new Error('The toast is not on screen')
    }
    const hover = await sampleCard(
      page,
      async () => {
        await page.mouse.move(rest.x + rest.width * 0.3, rest.y + 12, { steps: 4 })
        await page.mouse.move(rest.x + rest.width * 0.7, rest.y + rest.height / 2, { steps: 8 })
      },
      true
    )
    const leave = await sampleCard(page, () => page.mouse.move(5, 5, { steps: 4 }), false)
    for (const [index, frame] of [...hover, ...leave].entries()) {
      expect(Math.abs(frame.top - rest.y), `top moved at frame ${index}`).toBeLessThanOrEqual(
        TOLERANCE
      )
      expect(Math.abs(frame.height - rest.height), `height at frame ${index}`).toBeLessThanOrEqual(
        TOLERANCE
      )
    }
    expect(hover.length).toBeGreaterThan(2)
  })
}
