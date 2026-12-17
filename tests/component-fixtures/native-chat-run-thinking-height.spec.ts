import { expect, test } from '@playwright/test'

// A quiet run's header adds " · Thinking" and drops it when the next content arrives; neither may
// change the header's height, or the transcript below it moves.

declare global {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- Window needs declaration merging.
  interface Window {
    /** Set by the NativeChatToolRunThinking fixture. */
    __setRunThinking?: (thinking: boolean) => void
  }
}

const LOAD_TIMEOUT = 30_000
const HEADER = '[data-native-chat-tool-run-state]'

for (const theme of ['dark', 'light'] as const) {
  test(`the Thinking suffix keeps a just-fitting header one line (${theme})`, async ({ page }) => {
    await page.goto(
      `/fixtures.html?id=native-chat/tools/runs/NativeChatToolRunThinking:quiet&theme=${theme}`
    )
    await expect(page.locator('html')).toHaveAttribute('data-fixture-state', 'ready', {
      timeout: LOAD_TIMEOUT
    })
    await expect(page.locator(HEADER)).toBeVisible({ timeout: LOAD_TIMEOUT })

    // Narrow the run to the least width that still fits its sentence on one line.
    const heights = await page.evaluate(async (selector) => {
      const run = document.querySelector<HTMLElement>('[data-fixture-run]')!
      const header = (): HTMLElement => document.querySelector<HTMLElement>(selector)!
      const height = (): number => header().getBoundingClientRect().height
      const frame = (): Promise<void> => new Promise((done) => requestAnimationFrame(() => done()))
      run.style.width = '2000px'
      await frame()
      const oneLine = height()
      let fits = 2000
      let wraps = 40
      while (fits - wraps > 1) {
        const width = Math.floor((fits + wraps) / 2)
        run.style.width = `${width}px`
        if (height() === oneLine) {
          fits = width
        } else {
          wraps = width
        }
      }
      // Each width: height without, with and again without the suffix, and whether it shows whole.
      const toggle = async (width: number) => {
        run.style.width = `${width}px`
        await frame()
        const before = height()
        window.__setRunThinking!(true)
        await frame()
        await frame()
        await frame()
        const suffix = [...header().querySelectorAll('span')].find(
          (span) => span.textContent === 'Thinking'
        )
        const check = header().querySelector('svg.lucide-check')
        const sentence = header().querySelector('[aria-live]')
        const runRight = run.getBoundingClientRect().right
        // Both marks show whole, and the order reads sentence, ✓, then " · Thinking".
        const shown =
          suffix !== undefined &&
          check !== null &&
          suffix.getBoundingClientRect().right <= runRight &&
          check.getBoundingClientRect().right <= runRight
        const ordered =
          shown &&
          sentence !== null &&
          sentence.getBoundingClientRect().right <= check.getBoundingClientRect().left &&
          check.getBoundingClientRect().right <= suffix.getBoundingClientRect().left
        // The ✓ keeps one gap from the drawn sentence, which a CSS ellipsis would leave short of its box.
        const gap =
          sentence && check
            ? Math.round(
                check.getBoundingClientRect().left - sentence.getBoundingClientRect().right
              )
            : null
        const clipped = sentence !== null && sentence.scrollWidth > sentence.clientWidth
        const cut = sentence?.querySelector('[aria-hidden]')?.textContent?.endsWith('…') ?? false
        const during = height()
        window.__setRunThinking!(false)
        await frame()
        await frame()
        return { before, during, after: height(), shown, ordered, gap, clipped, cut }
      }
      return {
        oneLine,
        wide: await toggle(Math.max(720, fits + 200)),
        between: await toggle(fits + 30),
        fitting: await toggle(fits),
        wrapped: await toggle(Math.floor(fits * 0.7))
      }
    }, HEADER)

    // Whole at 720; cut once the suffix crowds it; the ✓ keeps the same gap at every width.
    const gap = heights.wide.gap
    for (const [width, cut] of [
      [heights.wide, false],
      [heights.between, true],
      [heights.fitting, true]
    ] as const) {
      expect(width).toEqual({
        before: heights.oneLine,
        during: heights.oneLine,
        after: heights.oneLine,
        shown: true,
        ordered: true,
        gap,
        clipped: false,
        cut
      })
    }
    // A sentence already on two lines keeps them.
    expect(heights.wrapped.before).toBeGreaterThan(heights.oneLine)
    expect(heights.wrapped).toEqual({
      before: heights.wrapped.before,
      during: heights.wrapped.before,
      after: heights.wrapped.before,
      shown: true,
      ordered: true,
      gap: heights.wrapped.gap,
      clipped: heights.wrapped.clipped,
      cut: false
    })
  })
}
