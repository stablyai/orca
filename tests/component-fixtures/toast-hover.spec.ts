import { expect, test, type Page } from '@playwright/test'

// The star prompt and the plugin update toast must not move while hovered. Their bodies load lazily;
// a toast the toaster measured before its body rendered dropped onto the status bar on hover.
// Real pointer, cold page, motion on so the toaster's expand transition is sampled frame by frame,
// and a 600px viewport: the narrowest main window, where the toaster switches to its narrow layout.
test.use({ viewport: { width: 600, height: 480 }, reducedMotion: 'no-preference' })

type Rect = { top: number; bottom: number; height: number }
type Frame = { card: Rect; other: Rect | null; expanded: boolean }

declare global {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- Window needs declaration merging.
  interface Window {
    /** Frames recorded by startSampling in the fixture page. */
    __toastHoverFrames?: Frame[]
    __toastHoverSampling?: boolean
  }
}

// The toast's own card; the toaster wraps it, so it is a descendant, not a child.
const CARD = '[data-sonner-toast] .shadow-notice'
const TOLERANCE = 0.5
// A cold fixture page compiles on first load; give it longer than the default expect timeout.
const LOAD_TIMEOUT = 30_000
// Sonner's transform/height transition is 400ms; sample a little past it.
const TRANSITION_MS = 600

const TOASTS = [
  {
    name: 'star prompt',
    fixture: 'star-nag/StarNagToastHover',
    corner: 'corner',
    stacked: 'stacked'
  },
  {
    name: 'plugin update',
    fixture: 'plugins/review/PluginUpdateReview',
    corner: 'toastHover',
    stacked: 'toastHoverStacked'
  }
] as const

async function openScene(page: Page, id: string, toasts: number, theme: string): Promise<void> {
  await page.goto(`/fixtures.html?id=${id}&theme=${theme}`)
  await expect(page.locator('html')).toHaveAttribute('data-fixture-state', 'ready', {
    timeout: LOAD_TIMEOUT
  })
  await expect(page.locator(CARD)).toBeVisible({ timeout: LOAD_TIMEOUT })
  await expect(page.locator('[data-sonner-toast]')).toHaveCount(toasts)
  // Past the enter transition and any late content: the card holds still across a transition's length.
  await expect
    .poll(
      async () => {
        const first = await page.locator(CARD).boundingBox()
        await page.waitForTimeout(TRANSITION_MS)
        const second = await page.locator(CARD).boundingBox()
        return (
          first !== null &&
          second !== null &&
          first.y === second.y &&
          first.height === second.height
        )
      },
      { timeout: LOAD_TIMEOUT }
    )
    .toBe(true)
}

/** Records, every animation frame until stopped, the card's box, the other toast's box, and whether the stack is expanded. */
async function startSampling(page: Page): Promise<void> {
  await page.evaluate((selector) => {
    const box = (element: Element): Rect => {
      const { top, bottom, height } = element.getBoundingClientRect()
      return { top, bottom, height }
    }
    const frames: Frame[] = []
    window.__toastHoverFrames = frames
    window.__toastHoverSampling = true
    const tick = (): void => {
      const card = document.querySelector(selector)
      const toasts = [...document.querySelectorAll('[data-sonner-toast]')]
      const other = toasts.find((toast) => !toast.contains(card))
      if (card) {
        frames.push({
          card: box(card),
          other: other ? box(other) : null,
          expanded: toasts.every((toast) => toast.getAttribute('data-expanded') === 'true')
        })
      }
      if (window.__toastHoverSampling) {
        requestAnimationFrame(tick)
      }
    }
    tick()
  }, CARD)
}

function stopSampling(page: Page): Promise<Frame[]> {
  return page.evaluate(() => {
    window.__toastHoverSampling = false
    return window.__toastHoverFrames ?? []
  })
}

function expectStackExpanded(page: Page, expanded: boolean): Promise<void> {
  return expect(page.locator(`[data-sonner-toast][data-expanded="${!expanded}"]`)).toHaveCount(0, {
    timeout: LOAD_TIMEOUT
  })
}

function expectCardStill(frames: Frame[], rest: Rect): void {
  // Sampled from before the pointer moved until past the transition, so it spans every moving frame.
  expect(frames.length).toBeGreaterThan(2)
  for (const [index, { card }] of frames.entries()) {
    expect(Math.abs(card.top - rest.top), `card top moved at frame ${index}`).toBeLessThanOrEqual(
      TOLERANCE
    )
    expect(
      Math.abs(card.height - rest.height),
      `card height changed at frame ${index}`
    ).toBeLessThanOrEqual(TOLERANCE)
  }
}

async function hoverAndLeave(page: Page): Promise<{ rest: Frame; hover: Frame[]; leave: Frame[] }> {
  await page.mouse.move(5, 5)
  await startSampling(page)
  const [rest] = await stopSampling(page)
  const card = await page.locator(CARD).boundingBox()
  if (!rest || !card) {
    throw new Error('The toast is not on screen')
  }
  await startSampling(page)
  // Enter over the headline and wander across the card, the way a person reads it.
  await page.mouse.move(card.x + card.width * 0.3, card.y + 12, { steps: 4 })
  await page.mouse.move(card.x + card.width * 0.7, card.y + card.height / 2, { steps: 8 })
  await expectStackExpanded(page, true)
  await page.waitForTimeout(TRANSITION_MS)
  const hover = await stopSampling(page)
  await startSampling(page)
  await page.mouse.move(5, 5, { steps: 4 })
  await expectStackExpanded(page, false)
  await page.waitForTimeout(TRANSITION_MS)
  const leave = await stopSampling(page)
  return { rest, hover, leave }
}

for (const theme of ['dark', 'light'] as const) {
  for (const scene of TOASTS) {
    test.describe(`${scene.name} ${theme}`, () => {
      test('hovering the toast alone leaves it in place through expand and leave', async ({
        page
      }) => {
        await openScene(page, `${scene.fixture}:${scene.corner}`, 1, theme)
        const { rest, hover, leave } = await hoverAndLeave(page)
        expectCardStill(hover, rest.card)
        expectCardStill(leave, rest.card)
        expect(hover.at(-1)?.expanded).toBe(true)
        expect(leave.at(-1)?.expanded).toBe(false)
      })

      test('hovering fans the toast behind it out above, and the toast stays put', async ({
        page
      }) => {
        await openScene(page, `${scene.fixture}:${scene.stacked}`, 2, theme)
        const { rest, hover, leave } = await hoverAndLeave(page)
        expectCardStill(hover, rest.card)
        expectCardStill(leave, rest.card)
        const settled = hover.at(-1)
        expect(settled?.expanded).toBe(true)
        expect(rest.other).not.toBeNull()
        // The other toast ends clear of, and above, the hovered card.
        expect(settled!.other!.bottom).toBeLessThanOrEqual(settled!.card.top + TOLERANCE)
        expect(leave.at(-1)?.expanded).toBe(false)
      })
    })
  }
}
