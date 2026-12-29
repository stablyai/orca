// Rows are one line when plain running and two when they have more to say, and change in place.
// Imported by run.mjs.
import { region } from './fixture-session.mjs'

const note = (page, id, text) =>
  page.evaluate(([row, value]) => window.__workerDockHarness.note(row, value), [id, text])

export async function runRowHeightChecks({ check, scene, assert }) {
  await check('a touch-sized Stop stays inside a one-line row', () =>
    scene('threeOpen720', { touch: true }, async (page) => {
      const row = page.locator('[data-worker-dock-state="running"]').first()
      const inside = await row.evaluate((element) => {
        const box = element.getBoundingClientRect()
        const action = element.querySelector('[data-worker-dock-action]').getBoundingClientRect()
        return {
          height: box.height,
          fits: action.top >= box.top && action.bottom <= box.bottom,
          action: action.height
        }
      })
      assert(Math.abs(inside.height - 32) <= 2, `row is ${inside.height}px`)
      assert(inside.action >= 28, `action is ${inside.action}px, not touch-sized`)
      assert(inside.fits, 'Stop overflows its row')
    })
  )

  await check('rows that gain notes in place grow, and the list fades once it overflows', () =>
    scene('eightOpen720', {}, async (page) => {
      const mask = () => region(page).evaluate((element) => getComputedStyle(element).maskImage)
      assert((await mask()) === 'none', `eight one-line rows fade: ${await mask()}`)
      for (let index = 0; index < 8; index++) {
        await note(page, `dock:${index}`, 'Running renderer typecheck')
      }
      await page.waitForTimeout(150)
      const height = await page
        .locator('[data-worker-dock-row]')
        .first()
        .evaluate((r) => r.getBoundingClientRect().height)
      assert(Math.abs(height - 52) <= 2, `a row with a note is ${height}px`)
      assert((await mask()).includes('gradient'), 'an overflowing list does not fade')
      for (let index = 0; index < 8; index++) {
        await note(page, `dock:${index}`, undefined)
      }
      await page.waitForTimeout(150)
      assert((await mask()) === 'none', 'a list that fits again stays faded')
    })
  )

  await check('a windowed list holds still when a row above the view gains a line', () =>
    scene('fortyOpen720', {}, async (page) => {
      const list = region(page)
      const box = await list.boundingBox()
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
      await page.mouse.wheel(0, 600)
      await page.waitForTimeout(250)
      // While the reader is still scrolling up, the last row above the view gains a line.
      await page.mouse.wheel(0, -40)
      await page.waitForTimeout(40)
      const { before, after } = await list.evaluate(async (element) => {
        const top = element.getBoundingClientRect().top
        const drawn = () => [...element.querySelectorAll('[data-worker-dock-row]')]
        const firstVisible = () =>
          drawn()
            .map((row) => ({
              id: row.getAttribute('data-worker-dock-row'),
              top: Math.round(row.getBoundingClientRect().top - top)
            }))
            .sort((a, b) => a.top - b.top)
            .find((row) => row.top >= 0)
        const above = drawn()
          .findLast((row) => row.getBoundingClientRect().bottom <= top)
          ?.getAttribute('data-worker-dock-row')
        const start = firstVisible()
        window.__workerDockHarness.note(above, 'Running renderer typecheck')
        for (let frame = 0; frame < 10; frame++) {
          await new Promise((resolve) => requestAnimationFrame(resolve))
        }
        return { before: start, after: firstVisible() }
      })
      assert(
        after.id === before.id && Math.abs(after.top - before.top) <= 1,
        `view moved: ${JSON.stringify(before)} -> ${JSON.stringify(after)}`
      )
    })
  )
}
