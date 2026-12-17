import { expect, test, type Page } from '@playwright/test'

// A run header is one line in every state and at every width: a quiet run adds " · Thinking" and
// drops it when the next content arrives without moving the transcript below it.

declare global {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- Window needs declaration merging.
  interface Window {
    /** Set by the NativeChatToolRunThinking fixture. */
    __setRunThinking?: (thinking: boolean) => void
  }
}

const LOAD_TIMEOUT = 30_000
const HEADER = '[data-native-chat-tool-run-state]'

async function open(page: Page, state: string, theme: string): Promise<void> {
  await page.goto(
    `/fixtures.html?id=native-chat/tools/runs/NativeChatToolRunThinking:${state}&theme=${theme}`
  )
  await expect(page.locator('html')).toHaveAttribute('data-fixture-state', 'ready', {
    timeout: LOAD_TIMEOUT
  })
  await expect(page.locator(HEADER)).toBeVisible({ timeout: LOAD_TIMEOUT })
}

/** Header height at each width, after two frames. */
function heightsAt(page: Page, widths: readonly number[]): Promise<number[]> {
  return page.evaluate(
    async ({ selector, widths }) => {
      const run = document.querySelector<HTMLElement>('[data-fixture-run]')!
      const frame = (): Promise<void> => new Promise((done) => requestAnimationFrame(() => done()))
      const heights: number[] = []
      for (const width of widths) {
        run.style.width = `${width}px`
        await frame()
        await frame()
        heights.push(document.querySelector(selector)!.getBoundingClientRect().height)
      }
      return heights
    },
    { selector: HEADER, widths }
  )
}

for (const theme of ['dark', 'light'] as const) {
  test(`a run header stays one line with Thinking at every width (${theme})`, async ({ page }) => {
    await open(page, 'quiet', theme)

    const result = await page.evaluate(async (selector) => {
      const run = document.querySelector<HTMLElement>('[data-fixture-run]')!
      const header = (): HTMLElement => document.querySelector<HTMLElement>(selector)!
      const sentence = (): HTMLElement => header().querySelector<HTMLElement>('[aria-live]')!
      const frame = (): Promise<void> => new Promise((done) => requestAnimationFrame(() => done()))
      const truncated = (): boolean => sentence().scrollWidth > sentence().clientWidth
      run.style.width = '2000px'
      await frame()
      const oneLine = header().getBoundingClientRect().height
      // The least width whose sentence shows whole without the suffix.
      let fits = 2000
      let cuts = 40
      while (fits - cuts > 1) {
        const width = Math.floor((fits + cuts) / 2)
        run.style.width = `${width}px`
        if (truncated()) {
          cuts = width
        } else {
          fits = width
        }
      }
      // Each width: height without, with and again without the suffix, and how the suffix sits.
      const toggle = async (width: number) => {
        run.style.width = `${width}px`
        await frame()
        const before = header().getBoundingClientRect().height
        window.__setRunThinking!(true)
        await frame()
        await frame()
        const suffix = [...header().querySelectorAll('span')].find(
          (span) => span.textContent === 'Thinking'
        )
        const check = header().querySelector('svg.lucide-check')
        const box = (element: Element): DOMRect => element.getBoundingClientRect()
        const runRight = box(run).right
        // Both marks show whole, and the order reads sentence, ✓, then " · Thinking".
        const shown =
          suffix !== undefined &&
          check !== null &&
          box(suffix).right <= runRight &&
          box(check).right <= runRight
        const ordered =
          shown && box(sentence()).right <= box(check).left && box(check).right <= box(suffix).left
        const gap = check ? Math.round(box(check).left - box(sentence()).right) : null
        const cut = truncated()
        const during = header().getBoundingClientRect().height
        window.__setRunThinking!(false)
        await frame()
        await frame()
        const after = header().getBoundingClientRect().height
        return { before, during, after, shown, ordered, gap, truncated: cut }
      }
      return {
        oneLine,
        fits,
        widths: {
          wide: await toggle(Math.max(720, fits + 200)),
          between: await toggle(fits + 30),
          narrow: await toggle(fits),
          narrower: await toggle(348)
        }
      }
    }, HEADER)

    expect(result.fits).toBeGreaterThan(348)
    // Whole when wide; truncated once the suffix crowds it; the ✓ keeps one gap at every width.
    const gap = result.widths.wide.gap
    for (const [name, truncated] of [
      ['wide', false],
      ['between', true],
      ['narrow', true],
      ['narrower', true]
    ] as const) {
      expect({ name, ...result.widths[name] }).toEqual({
        name,
        before: result.oneLine,
        during: result.oneLine,
        after: result.oneLine,
        shown: true,
        ordered: true,
        gap,
        truncated
      })
    }

    // Settled and running headers are that same one line at the same widths.
    const widths = [720, result.fits + 30, result.fits, 348]
    for (const state of ['settled', 'running']) {
      await open(page, state, theme)
      expect({ state, heights: await heightsAt(page, widths) }).toEqual({
        state,
        heights: widths.map(() => result.oneLine)
      })
    }
  })
}
