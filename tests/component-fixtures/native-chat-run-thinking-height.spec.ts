import { expect, test, type Page } from '@playwright/test'

// A run header is one line in every state and at every width: a quiet run adds " · Thinking" and
// drops it when the next content arrives without moving the transcript below it.
const HEADER = '[data-native-chat-tool-run-state]'
const TIMEOUT = { timeout: 30_000 }
const open = async (page: Page, state: string, theme: string) => {
  await page.goto(
    `/fixtures.html?id=native-chat/tools/runs/NativeChatToolRunThinking:${state}&theme=${theme}`
  )
  await expect(page.locator('html')).toHaveAttribute('data-fixture-state', 'ready', TIMEOUT)
  await expect(page.locator(HEADER)).toBeVisible(TIMEOUT)
}

for (const theme of ['dark', 'light'] as const) {
  test(`a run header stays one line with Thinking at every width (${theme})`, async ({ page }) => {
    await open(page, 'quiet', theme)
    const { oneLine, fits, rows } = await page.evaluate(async (selector) => {
      const run = document.querySelector<HTMLElement>('[data-fixture-run]')!
      const header = () => document.querySelector<HTMLElement>(selector)!
      const sentence = () => header().querySelector<HTMLElement>('[aria-live]')!
      const box = (el: Element) => el.getBoundingClientRect()
      const raf = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
      const truncated = () => sentence().scrollWidth > sentence().clientWidth
      const setThinking = (v: boolean) => {
        const fn: unknown = Reflect.get(window, '__setRunThinking')
        if (typeof fn === 'function') {
          fn(v)
        }
      }
      run.style.width = '2000px'
      await raf()
      const oneLine = box(header()).height
      let [fits, cuts] = [2000, 40]
      while (fits - cuts > 1) {
        const w = Math.floor((fits + cuts) / 2)
        run.style.width = `${w}px`
        ;[cuts, fits] = truncated() ? [w, fits] : [cuts, w]
      }
      const rows: (number | boolean | null)[][] = []
      for (const width of [Math.max(720, fits + 200), fits + 30, fits, 348]) {
        run.style.width = `${width}px`
        await raf()
        const before = box(header()).height
        setThinking(true)
        await raf()
        const spans = [...header().querySelectorAll('span')]
        const suffix = spans.find((s) => s.textContent === 'Thinking')
        const check = header().querySelector('svg.lucide-check')
        const [s, c, t] = [box(sentence()), check ? box(check) : null, suffix ? box(suffix) : null]
        const shown = !!c && !!t && t.right <= box(run).right && c.right <= box(run).right
        const ordered = shown && s.right <= c.left && c.right <= t.left
        const gap = c ? Math.round(c.left - s.right) : null
        const [cut, during] = [truncated(), box(header()).height]
        setThinking(false)
        await raf()
        rows.push([before, during, box(header()).height, shown, ordered, gap, cut])
      }
      return { oneLine, fits, rows }
    }, HEADER)

    expect(fits).toBeGreaterThan(348)
    const gap = rows[0]![5]
    expect(rows).toEqual(
      [false, true, true, true].map((cut) => [oneLine, oneLine, oneLine, true, true, gap, cut])
    )

    const widths = [720, fits + 30, fits, 348]
    for (const state of ['settled', 'running']) {
      await open(page, state, theme)
      const heights = await page.evaluate(
        async ({ sel, ws }) => {
          const run = document.querySelector<HTMLElement>('[data-fixture-run]')!
          const out: number[] = []
          for (const w of ws) {
            run.style.width = `${w}px`
            await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
            out.push(document.querySelector(sel)!.getBoundingClientRect().height)
          }
          return out
        },
        { sel: HEADER, ws: widths }
      )
      expect({ state, heights }).toEqual({ state, heights: widths.map(() => oneLine) })
    }
  })
}
