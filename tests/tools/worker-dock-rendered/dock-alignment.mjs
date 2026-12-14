// Every row above the message box shares one left and one right edge. Measures real bounding boxes
// in headless Chromium at 320, 390 and 720px, light and dark, with and without the goal, the queue,
// a failed chip, the open panel and a prompt card. Start the fixture server
// (`pnpm dev:fixtures --port 5600 --strictPort`), then run
// `node tests/tools/worker-dock-rendered/dock-alignment.mjs [baseUrl] [shotDir]`.
import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { createFixtureSession } from './fixture-session.mjs'

const base = process.argv[2] ?? 'http://127.0.0.1:5600'
const shots = process.argv[3]
const { browser, results, open, check, assert } = await createFixtureSession({
  base,
  fixture: 'native-chat/tools/tasks/dock/DockAlignment'
})

// The first bordered box at or under each row's root. The chip hugs its label and the open panel
// is capped narrower, both centered over the rows, so they are checked for their centers instead.
const ROWS = [
  ['chip', '[data-worker-dock-chip]'],
  ['panel', '[data-worker-dock-card]'],
  ['tray', '[data-native-chat-composer-tray-frame]'],
  ['prompt', '[data-native-chat-question-card]'],
  ['composer', '[data-composer-field] [data-native-chat-dock-pinned]']
]

const measure = (page) =>
  page.evaluate((rows) => {
    const bordered = (root) =>
      [root, ...root.querySelectorAll('*')].find((element) => {
        const style = getComputedStyle(element)
        return (
          Number.parseFloat(style.borderLeftWidth) > 0 &&
          Number.parseFloat(style.borderRightWidth) > 0
        )
      })
    return rows.flatMap(([name, selector]) => {
      const root = document.querySelector(selector)
      const box = root && bordered(root)
      if (!box || box.getClientRects().length === 0) {
        return []
      }
      const rect = box.getBoundingClientRect()
      const icon = box.querySelector('svg, [data-worker-dock-glyph]')
      return [
        {
          name,
          left: Math.round(rect.left * 10) / 10,
          right: Math.round(rect.right * 10) / 10,
          icon: icon ? Math.round(icon.getBoundingClientRect().left * 10) / 10 : null
        }
      ]
    })
  }, ROWS)

const VARIANTS = ['full', 'open', 'failed', 'bare', 'goalOnly', 'prompt']
for (const width of [320, 390, 720]) {
  for (const theme of ['light', 'dark']) {
    for (const variant of VARIANTS) {
      const scene = `${variant}${width}`
      await check(`one left and right edge: ${scene} ${theme}`, async () => {
        const { page } = await open(scene, { width: width + 40, height: 900, theme })
        await page.waitForTimeout(150)
        const rows = await measure(page)
        const table = rows
          .map((row) => `${row.name} L${row.left} R${row.right ?? '-'} I${row.icon ?? '-'}`)
          .join(' | ')
        console.log(`  ${scene} ${theme}: ${table}`)
        const base =
          rows.find((row) => row.name === 'composer') ?? rows.find((row) => row.name === 'prompt')
        assert(base, 'no base row')
        const centered = new Set(['chip', 'panel'])
        const inset = base.name === 'composer' ? 8 : 0
        for (const box of rows.filter((row) => row.name === 'tray')) {
          assert(
            Math.abs(box.left - (base.left + inset)) <= 1,
            `tray left ${box.left} expected ${base.left + inset}`
          )
          assert(
            Math.abs(box.right - (base.right - inset)) <= 1,
            `tray right ${box.right} expected ${base.right - inset}`
          )
        }
        const bleed = await page.evaluate(() => {
          const tray = document.querySelector('[data-native-chat-composer-tray-frame]')
          const card = document.querySelector(
            '[data-composer-field] [data-native-chat-dock-pinned]'
          )
          if (!tray?.getClientRects().length || !card?.getClientRects().length) {
            return null
          }
          const trayBox = tray.getBoundingClientRect()
          const cardBox = card.getBoundingClientRect()
          if (trayBox.bottom <= cardBox.top + 0.5) {
            return null
          }
          const paint = document
            .createElement('canvas')
            .getContext('2d', { willReadFrequently: true })
          paint.fillStyle = getComputedStyle(card).backgroundColor
          paint.fillRect(0, 0, 1, 1)
          const x = (trayBox.left + trayBox.right) / 2
          const y = (cardBox.top + Math.min(trayBox.bottom, cardBox.bottom)) / 2
          return {
            alpha: paint.getImageData(0, 0, 1, 1).data[3],
            onTop: card.contains(document.elementFromPoint(x, y))
          }
        })
        if (bleed) {
          assert(bleed.onTop, 'tray paints over the message box where it tucks under')
          assert(
            bleed.alpha === 255,
            `message box alpha ${bleed.alpha} lets the tucked tray show through`
          )
        }
        const lefts = [base.left]
        const rights = [base.right]
        const center = (base.left + base.right) / 2
        for (const box of rows.filter((row) => centered.has(row.name))) {
          assert(
            Math.abs((box.left + box.right) / 2 - center) <= 1,
            `${box.name} centered at ${(box.left + box.right) / 2}, rows at ${center}`
          )
          assert(
            box.left >= Math.min(...lefts) - 1 && box.right <= Math.max(...rights) + 1,
            `${box.name} runs past the rows`
          )
        }
        if (shots) {
          await page.evaluate(
            ([left, right]) => {
              for (const x of [left, right]) {
                const guide = document.createElement('div')
                guide.setAttribute('data-alignment-guide', '')
                guide.style.cssText = `position:fixed;top:0;bottom:0;left:${x - 0.5}px;width:0;border-left:1px dashed #ef4444;z-index:99999;pointer-events:none`
                document.body.append(guide)
              }
            },
            [Math.min(...lefts), Math.max(...rights)]
          )
          mkdirSync(shots, { recursive: true })
          await page.screenshot({ path: path.join(shots, `${scene}.${theme}.png`) })
          await page.evaluate(() =>
            document.querySelectorAll('[data-alignment-guide]').forEach((guide) => guide.remove())
          )
        }
      })
    }
  }
}

await browser.close()
const failed = results.filter((result) => !result.ok).length
console.log(`${results.length - failed} passed, ${failed} failed`)
process.exit(failed ? 1 : 0)
