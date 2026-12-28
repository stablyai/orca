import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { expect, test, type Locator, type Page } from '@stablyai/playwright-test'

// Guards a data loss: Resume leaves a queue's header on its own (a usage limit starts, a pause ends),
// and if Clear all slides into its place, the click already on its way deletes the queue for good.

type Phase = 'paused' | 'limit' | 'limitPaused' | 'limitOtherAgent' | 'ended'
type Scene = { phase: Phase; sendAll: boolean; width: number; run: number }
declare global {
  // oxlint-disable-next-line typescript-eslint/consistent-type-definitions -- declaration merging requires interface
  interface Window {
    __queueHeaderHarness?: { actions: string[]; show: (scene: Partial<Scene>) => void }
  }
}
type Box = { left: number; right: number; top: number; bottom: number }

const FIXTURE = 'native-chat/queue/NativeChatQueueHeader'
const SHOT_SCRIPT = 'config/scripts/component-fixtures/fixtures-shot.mjs'
const ENGLISH = { resume: 'Resume', sendAll: 'Send all', clear: 'Clear all' }
const GERMAN = { resume: 'Fortsetzen', sendAll: 'Alle senden', clear: 'Warteschlange leeren' }
const root = process.cwd()

const fixtureCommand = (...args: string[]) =>
  execFileSync(process.execPath, [SHOT_SCRIPT, ...args], {
    cwd: root,
    encoding: 'utf8',
    timeout: 170_000
  })

// One worker: the tests share a fixture server, which the last one stops.
test.describe.configure({ mode: 'default' })
// The headless Chrome already on the machine; the app under test is not involved.
test.use({ channel: 'chrome', viewport: { width: 1000, height: 760 } })

test.beforeAll(() => {
  // A cold fixture server compiles the renderer before its first page.
  test.setTimeout(180_000)
  fixtureCommand(`${FIXTURE}:harness`)
})
test.afterAll(() => {
  fixtureCommand('--stop')
})

const queue = (page: Page): Locator => page.locator('[data-native-chat-queue]')
const button = (page: Page, name: string): Locator =>
  queue(page).getByRole('button', { name, exact: true })

async function openFixture(page: Page, name: string): Promise<void> {
  const { url }: { url: string } = JSON.parse(
    readFileSync(path.join(root, '.cache/fixtures/server.json'), 'utf8')
  )
  await page.goto(`${url}/fixtures.html?id=${encodeURIComponent(`${FIXTURE}:${name}`)}`)
  await expect(page.locator('html')).toHaveAttribute('data-fixture-state', 'ready', {
    timeout: 60_000
  })
}

const show = (page: Page, scene: Partial<Scene>): Promise<void> =>
  page.evaluate((next) => {
    const harness = window.__queueHeaderHarness
    if (!harness) {
      throw new Error('The queue header fixture is not mounted.')
    }
    harness.show(next)
  }, scene)

const actions = (page: Page): Promise<string[]> =>
  page.evaluate(() => window.__queueHeaderHarness?.actions.splice(0) ?? [])

/** Sizes the chat so the box the header's breakpoints read is exactly `width` wide. */
async function showAtWidth(page: Page, width: number, scene: Partial<Scene>): Promise<void> {
  const row = queue(page).locator('[data-composer-tray-row]')
  const measure = () => row.evaluate((element) => element.clientWidth)
  await show(page, { ...scene, width })
  await show(page, { width: width + (width - (await measure())) })
  expect(await measure()).toBe(width)
}

async function box(locator: Locator): Promise<Box> {
  await expect(locator).toHaveCount(1)
  return locator.evaluate((element) => {
    const { left, right, top, bottom } = element.getBoundingClientRect()
    return { left, right, top, bottom }
  })
}

const covers = (a: Box, b: Box): boolean =>
  Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0.5 &&
  Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0.5

/** Where the header's buttons may end: its row, inside the row's own padding. */
const headerRow = (page: Page): Promise<Box> =>
  queue(page)
    .locator('[data-native-chat-dock-pinned] > div')
    .first()
    .evaluate((element) => {
      const { left, right, top, bottom } = element.getBoundingClientRect()
      const style = getComputedStyle(element)
      return {
        left: left + Number.parseFloat(style.paddingLeft),
        right: right - Number.parseFloat(style.paddingRight),
        top,
        bottom
      }
    })

async function expectInsideRow(page: Page, buttons: Locator[]): Promise<Box[]> {
  const row = await headerRow(page)
  const boxes: Box[] = []
  for (const locator of buttons) {
    const bounds = await box(locator)
    expect(bounds.left).toBeGreaterThanOrEqual(row.left - 0.5)
    expect(bounds.right).toBeLessThanOrEqual(row.right + 0.5)
    expect(bounds.top).toBeGreaterThanOrEqual(row.top - 0.5)
    expect(bounds.bottom).toBeLessThanOrEqual(row.bottom + 0.5)
    expect(await locator.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    boxes.push(bounds)
  }
  expect(Math.abs((boxes.at(-1)?.right ?? 0) - row.right)).toBeLessThanOrEqual(0.5)
  return boxes
}

type Labels = typeof ENGLISH

const headerNames = (labels: Labels, sendAll: boolean): string[] => [
  labels.resume,
  ...(sendAll ? [labels.sendAll] : []),
  labels.clear
]

/** Takes Resume away in every way it can go, with a press already on its way to it. */
async function expectNothingTakesResumesPlace(
  page: Page,
  labels: Labels,
  width: number,
  sendAll: boolean
): Promise<void> {
  const phases: Phase[] = [
    'limit',
    'limitPaused',
    ...(sendAll ? (['limitOtherAgent'] as const) : []),
    'ended'
  ]
  for (const [run, phase] of phases.entries()) {
    await test.step(phase, async () => {
      await showAtWidth(page, width, { phase: 'paused', sendAll, run })
      const before = await expectInsideRow(
        page,
        headerNames(labels, sendAll).map((name) => button(page, name))
      )
      const resume = before[0]
      const clearRight = before.at(-1)?.right ?? 0
      await page.mouse.move((resume.left + resume.right) / 2, (resume.top + resume.bottom) / 2)
      await actions(page)

      await show(page, { phase })
      await expect(button(page, labels.resume)).toHaveCount(0)
      const sendAllStays = sendAll && (phase === 'limitOtherAgent' || phase === 'ended')
      await expect(button(page, labels.sendAll)).toHaveCount(sendAllStays ? 1 : 0)
      await expect(button(page, labels.clear)).toHaveCount(phase === 'ended' ? 0 : 1)
      if (sendAllStays) {
        expect(covers(await box(button(page, labels.sendAll)), resume)).toBe(false)
      }
      if (phase !== 'ended') {
        const after = await box(button(page, labels.clear))
        expect(Math.abs(after.right - clearRight)).toBeLessThanOrEqual(0.5)
        expect(covers(after, resume)).toBe(false)
      }
      // The press that was already on its way to Resume.
      await page.mouse.down()
      await page.mouse.up()
      expect(await actions(page)).toEqual([])
    })
  }
}

// At 370 the row is too long, so the whole group must wrap; 351 is just under 22rem, 319 just under 20rem.
for (const width of [560, 370, 351, 319]) {
  for (const sendAll of [true, false]) {
    test(`${width}px, ${sendAll ? 'with' : 'without'} Send all: nothing takes Resume's place`, async ({
      page
    }) => {
      await openFixture(page, 'harness')
      const names = headerNames(ENGLISH, sendAll)
      await expectNothingTakesResumesPlace(page, ENGLISH, width, sendAll)

      await test.step('one line, in order', async () => {
        await showAtWidth(page, width, { phase: 'paused', sendAll, run: 10 })
        const boxes = await expectInsideRow(
          page,
          names.map((name) => button(page, name))
        )
        for (const [index, bounds] of boxes.entries()) {
          if (index > 0) {
            expect(bounds.left).toBeGreaterThanOrEqual(boxes[index - 1].right)
            expect(Math.abs(bounds.top - boxes[0].top)).toBeLessThanOrEqual(0.5)
          }
        }
      })

      await test.step('click, keyboard and Tab order', async () => {
        await showAtWidth(page, width, { phase: 'paused', sendAll, run: 11 })
        for (const [name, action] of [
          [ENGLISH.resume, 'resume'],
          [ENGLISH.clear, 'clear']
        ]) {
          const target = button(page, name)
          await target.click()
          expect(await actions(page)).toEqual([action])
          for (const key of ['Enter', 'Space']) {
            await target.focus()
            await page.keyboard.press(key)
            expect(await actions(page)).toEqual([action])
          }
        }
        await queue(page).locator('button[aria-controls]').first().focus()
        for (const name of names) {
          await page.keyboard.press('Tab')
          await expect(button(page, name)).toBeFocused()
        }
        await expect(button(page, ENGLISH.clear)).toHaveAttribute('title', ENGLISH.clear)
      })
    })
  }
}

test('long labels wrap inside the group, right-aligned and uncut', async ({ page }) => {
  await openFixture(page, 'german')
  const buttons = [GERMAN.resume, GERMAN.sendAll, GERMAN.clear].map((name) => button(page, name))
  await expect(buttons[0]).toHaveCount(1)
  for (const width of [353, 200]) {
    await showAtWidth(page, width, { phase: 'paused', sendAll: true })
    await expectInsideRow(page, buttons)
    await expectNothingTakesResumesPlace(page, GERMAN, width, true)
  }
})
