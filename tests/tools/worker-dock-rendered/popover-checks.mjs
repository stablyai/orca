// The chip's hover intent and the panel that opens 8px above it while the chip stays put. Imported
// by run.mjs.
import { card, chip, events, expanded, toggle } from './fixture-session.mjs'

const away = (page) => page.mouse.move(2, 2)
// From outside the chip, so the pointer always enters it (the warm page may have left it there).
const rest = async (page) => {
  await away(page)
  const box = await chip(page).boundingBox()
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
}
const hoverOpen = async (page, assert) => {
  await away(page)
  await page.waitForTimeout(400)
  await rest(page)
  await page.waitForTimeout(300)
  assert(await expanded(page), 'a resting pointer did not open it')
}

// The chip's and the panel's boxes on every frame for `ms`, starting now.
const frames = (page, ms) =>
  page.evaluate(
    (ms) =>
      new Promise((resolve) => {
        const out = []
        const start = performance.now()
        const step = () => {
          const chip = document.querySelector('[data-worker-dock-chip]').getBoundingClientRect()
          const panel = document.querySelector('[data-worker-dock-card]')
          out.push({
            chip: { x: chip.x, y: chip.y, width: chip.width, height: chip.height },
            opacity: panel ? Number(getComputedStyle(panel).opacity) : null
          })
          if (performance.now() - start < ms) {
            requestAnimationFrame(step)
          } else {
            resolve(out)
          }
        }
        step()
      }),
    ms
  )

// As the real message box does: it takes Escape (to stop a turn) and prevents the default.
const countComposerEscapes = (page) =>
  page.locator('[data-fixture-composer]').evaluate((element) => {
    window.__composerEscapes = 0
    element.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        window.__composerEscapes++
      }
    })
  })

export async function runPopoverChecks({ check, scene, assert }) {
  await check('a resting pointer opens the panel after a beat; a passing one does not', () =>
    scene('twentyFolded720', {}, async (page) => {
      await away(page)
      await page.waitForTimeout(400)
      assert(!(await expanded(page)), 'starts open')
      await rest(page)
      await page.waitForTimeout(60)
      assert(!(await expanded(page)), 'opened before the open delay')
      await page.waitForTimeout(250)
      assert(await expanded(page), 'a resting pointer did not open it')
      await away(page)
      await page.waitForTimeout(120)
      assert(await expanded(page), 'closed before the close delay')
      await page.waitForTimeout(400)
      assert(!(await expanded(page)), 'leaving did not close it')
      await rest(page)
      await page.waitForTimeout(60)
      await away(page)
      await page.waitForTimeout(400)
      assert(!(await expanded(page)), 'a passing pointer opened it')
    })
  )

  await check('the panel opens 8px above the chip, and the chip never moves', () =>
    scene('twentyFolded720', {}, async (page) => {
      const before = await chip(page).boundingBox()
      await toggle(page).focus()
      await page.keyboard.press('Enter')
      const opening = await frames(page, 300)
      const panel = await card(page).boundingBox()
      const after = await chip(page).boundingBox()
      const gap = after.y - (panel.y + panel.height)
      assert(Math.abs(gap - 8) <= 1, `the panel sits ${gap}px above the chip`)
      await page.keyboard.press('Escape')
      const closing = await frames(page, 300)
      for (const frame of [...opening, ...closing]) {
        for (const key of ['x', 'y', 'width', 'height']) {
          assert(
            Math.abs(frame.chip[key] - before[key]) <= 0.5,
            `the chip's ${key} moved: ${frame.chip[key]} from ${before[key]}`
          )
        }
      }
      assert(
        opening.some((frame) => frame.opacity !== null && frame.opacity < 1),
        'the panel did not fade in'
      )
    })
  )

  await check('opening animates no layout property', () =>
    scene('twentyFolded720', {}, async (page) => {
      await toggle(page).focus()
      await page.keyboard.press('Enter')
      const animated = await card(page).evaluate((panel) =>
        panel
          .getAnimations()
          .flatMap((animation) =>
            animation.effect
              .getKeyframes()
              .flatMap((frame) =>
                Object.keys(frame).filter(
                  (key) => !['offset', 'computedOffset', 'easing', 'composite'].includes(key)
                )
              )
          )
      )
      // Compositor-only: opacity, transforms and a constant filter, never box geometry.
      const layout = animated.filter(
        (key) => !['opacity', 'transform', 'translate', 'scale', 'rotate', 'filter'].includes(key)
      )
      assert(animated.length > 0, 'the panel did not animate')
      assert(layout.length === 0, `animates ${[...new Set(layout)].join()}`)
    })
  )

  await check('crossing the gap from the chip to the panel keeps it open', () =>
    scene('oneFolded720', {}, async (page) => {
      await hoverOpen(page, assert)
      const from = await chip(page).boundingBox()
      const to = await card(page).boundingBox()
      const x = from.x + from.width / 2
      // Into the 8px gap, resting there past the close delay: the bridge keeps it open.
      for (let y = from.y + 4; y > from.y - 4; y -= 1) {
        await page.mouse.move(x, y)
      }
      await page.waitForTimeout(400)
      assert(await expanded(page), 'resting in the gap closed it')
      for (let y = from.y - 4; y > to.y + to.height - 6; y -= 1) {
        await page.mouse.move(x, y)
      }
      await page.waitForTimeout(600)
      assert(await expanded(page), 'crossing the gap closed it')
    })
  )

  await check('the first click on a row of a hover-opened panel opens that worker', () =>
    scene('oneFolded720', {}, async (page) => {
      await hoverOpen(page, assert)
      await page.locator('[data-worker-dock-open]').first().click()
      const opened = (await events(page)).filter((event) => event.action === 'open')
      assert(opened.length === 1, `the first click opened ${opened.length} workers`)
    })
  )

  await check('a click toggles the panel; one it opened stays when the pointer leaves', () =>
    scene('twentyFolded720', {}, async (page) => {
      await away(page)
      await toggle(page).click()
      await away(page)
      await page.waitForTimeout(500)
      assert(await expanded(page), 'a click-opened panel closed when the pointer left')
      await toggle(page).click()
      await page.waitForTimeout(50)
      assert(!(await expanded(page)), 'a second click did not close it')
    })
  )

  await check('a click on a hover-opened panel pins it; a second click closes it', () =>
    scene('twentyFolded720', {}, async (page) => {
      await hoverOpen(page, assert)
      await page.mouse.down()
      await page.mouse.up()
      await page.waitForTimeout(50)
      assert(await expanded(page), 'the click closed the panel the hover had opened')
      await away(page)
      await page.waitForTimeout(500)
      assert(await expanded(page), 'a pinned panel closed when the pointer left')
      await toggle(page).click()
      await page.waitForTimeout(50)
      assert(!(await expanded(page)), 'a second click did not close it')
    })
  )

  await check('under reduced motion the panel opens at once', () =>
    scene('twentyFolded720', {}, async (page) => {
      await page.emulateMedia({ reducedMotion: 'reduce' })
      await toggle(page).focus()
      await page.keyboard.press('Enter')
      const [first] = await frames(page, 0)
      await page.emulateMedia({ reducedMotion: null })
      assert(first.opacity === 1, `first frame opacity ${first.opacity}`)
    })
  )

  await check('Escape closes a pointer-opened panel before the message box takes it', () =>
    scene('twentyFolded720', {}, async (page) => {
      await countComposerEscapes(page)
      await page.locator('[data-fixture-composer]').focus()
      await hoverOpen(page, assert)
      await page.keyboard.press('Escape')
      await page.waitForTimeout(100)
      assert(!(await expanded(page)), 'Escape did not close it')
      const inComposer = await page.evaluate(() =>
        document.activeElement?.hasAttribute('data-fixture-composer')
      )
      assert(inComposer, 'focus left the message box')
      assert((await page.evaluate(() => window.__composerEscapes)) === 0, 'the box took it too')
      await page.keyboard.press('Escape')
      assert((await page.evaluate(() => window.__composerEscapes)) === 1, 'Escape stayed taken')
    })
  )

  for (const { held, target } of [
    {
      held: 'Jump to latest',
      target: (page) => page.getByRole('button', { name: 'Jump to latest' })
    },
    { held: 'the chip', target: chip }
  ]) {
    await check(`Escape closes a key-opened panel the pointer on ${held} holds open`, () =>
      scene('jumpFolded720', {}, async (page) => {
        await away(page)
        await page.waitForTimeout(400)
        await countComposerEscapes(page)
        await toggle(page).focus()
        await page.keyboard.press('Enter')
        await page.waitForTimeout(300)
        await target(page).hover()
        await page.locator('[data-fixture-composer]').focus()
        await page.waitForTimeout(600)
        assert(await expanded(page), 'the pointer did not hold it open')
        await page.keyboard.press('Escape')
        await page.waitForTimeout(400)
        assert((await page.evaluate(() => window.__composerEscapes)) === 0, 'the box took it too')
        assert(!(await expanded(page)), 'Escape did not close it')
        await page.keyboard.press('Escape')
        assert((await page.evaluate(() => window.__composerEscapes)) === 1, 'Escape stayed taken')
      })
    )
  }

  await check('Escape from a row returns focus to the chip; Tab order follows the chip', () =>
    scene('twentyFolded720', {}, async (page) => {
      await toggle(page).focus()
      await page.keyboard.press('Enter')
      await page.keyboard.press('ArrowUp')
      const inRow = await page.evaluate(() =>
        Boolean(document.activeElement?.closest('[data-worker-dock-row]'))
      )
      assert(inRow, 'an arrow key did not reach a row')
      await page.keyboard.press('Escape')
      const onChip = await page.evaluate(() =>
        document.activeElement?.hasAttribute('data-worker-dock-pill')
      )
      assert(onChip, 'focus did not return to the chip')
      // Forward from the chip, where the panel's rows come next, while it is still leaving.
      await page.keyboard.press('Tab')
      const leaving = await page.evaluate(() => {
        const panel = document.querySelector('[data-worker-dock-panel]')
        return {
          mounted: Boolean(panel),
          focusable: Boolean(panel && !panel.closest('[inert]')),
          inRow: Boolean(document.activeElement?.closest('[data-worker-dock-row]'))
        }
      })
      if (leaving.mounted) {
        assert(!leaving.focusable, 'the leaving panel still takes focus')
      }
      assert(!leaving.inRow, 'Tab moved into a leaving row')
      assert(!(await expanded(page)), 'Escape did not close it')
      await toggle(page).focus()
      await page.keyboard.press('Enter')
      // Open, Tab from the chip reaches the panel it discloses.
      await page.keyboard.press('Tab')
      const reached = await page.evaluate(() =>
        Boolean(document.activeElement?.closest('[data-worker-dock-card]'))
      )
      assert(reached, 'Tab from the chip skipped the open panel')
    })
  )
}
