import { expect, test, type Page } from '@playwright/test'

// A run header stays one line in every state and width, including quiet " · Thinking".
const HEADER = '[data-native-chat-tool-run-state]'
const FIX = '/fixtures.html?id=native-chat/tools/runs/NativeChatToolRunThinking'
const TIMEOUT = { timeout: 30_000 }
const open = async (page: Page, state: string, theme: string) => {
  await page.goto(`${FIX}:${state}&theme=${theme}`)
  await expect(page.locator('html')).toHaveAttribute('data-fixture-state', 'ready', TIMEOUT)
  await expect(page.locator(HEADER)).toBeVisible(TIMEOUT)
}

for (const theme of ['dark', 'light'] as const) {
  test(`a run header stays one line with Thinking at every width (${theme})`, async ({ page }) => {
    await open(page, 'quiet', theme)
    const { oneLine, fits, rows } = await page.evaluate(async (sel) => {
      const run = document.querySelector<HTMLElement>('[data-fixture-run]')!
      const header = () => document.querySelector<HTMLElement>(sel)!
      const sentence = () => header().querySelector<HTMLElement>('[aria-live]')!
      const box = (el: Element) => el.getBoundingClientRect()
      const raf = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
      const truncated = () => sentence().scrollWidth > sentence().clientWidth
      const toggle: unknown = Reflect.get(window, '__setRunThinking')
      const set = (v: boolean) => typeof toggle === 'function' && toggle(v)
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
        set(true)
        await raf()
        const suf = [...header().querySelectorAll('span')].find((s) => s.textContent === 'Thinking')
        const check = header().querySelector('svg.lucide-check')
        const [s, c, t] = [box(sentence()), check ? box(check) : null, suf ? box(suf) : null]
        const inRun = !!c && !!t && t.right <= box(run).right && c.right <= box(run).right
        const ok = inRun && s.right <= c.left && c.right <= t.left
        const gap = c ? Math.round(c.left - s.right) : null
        const [cut, during] = [truncated(), box(header()).height]
        set(false)
        await raf()
        rows.push([before, during, box(header()).height, ok, gap, cut])
      }
      return { oneLine, fits, rows }
    }, HEADER)
    expect(fits).toBeGreaterThan(348)
    expect(rows).toEqual(
      [false, true, true, true].map((cut) => [oneLine, oneLine, oneLine, true, rows[0]![4], cut])
    )
    const ws = [720, fits + 30, fits, 348]
    for (const state of ['settled', 'running']) {
      await open(page, state, theme)
      const heights = await page.evaluate(async (widths) => {
        const run = document.querySelector<HTMLElement>('[data-fixture-run]')!
        const out: number[] = []
        for (const w of widths) {
          run.style.width = `${w}px`
          await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
          const h = document.querySelector('[data-native-chat-tool-run-state]')!
          out.push(h.getBoundingClientRect().height)
        }
        return out
      }, ws)
      expect({ state, heights }).toEqual({ state, heights: ws.map(() => oneLine) })
    }
  })
}
