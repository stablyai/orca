// Keyboard and visibility probes for Hotel E2E: reach the office with real Tab presses, find any
// focusable element a sighted keyboard user could not see, and check text is really on screen.
import type { Locator, Page } from '@stablyai/playwright-test'
import { expect } from '@stablyai/playwright-test'
import { HOTEL } from './hotel-native-drivers'

/** Press Tab, as a keyboard user would, until the office canvas has focus. */
export async function tabIntoOffice(page: Page): Promise<void> {
  await page.getByRole('searchbox', { name: 'Find a resident' }).focus()
  for (let i = 0; i < 40; i += 1) {
    await page.keyboard.press('Tab')
    const onCanvas = await page.evaluate(
      () => document.activeElement?.hasAttribute('data-hotel-office-canvas') === true
    )
    if (onCanvas) {
      return
    }
  }
  throw new Error('Tab never reached the Hotel office')
}

/** The keyboard cursor's caption once it names someone, e.g. "Agent 07, Working". */
export async function cursorCaption(page: Page): Promise<string> {
  const caption = page.locator(`${HOTEL} [data-hotel-keyboard-caption]`)
  await expect(caption).toBeVisible()
  const named = caption.locator('b')
  await expect(named).not.toHaveText('')
  return (await named.textContent()) ?? ''
}

/**
 * Every element inside the Hotel that Tab can reach but a sighted user could not see: not rendered,
 * visually hidden (sr-only style clipping), tiny, transparent or outside the Hotel's own box.
 */
export async function invisibleTabStops(page: Page): Promise<string[]> {
  return page.evaluate((selector) => {
    const root = document.querySelector(selector)
    if (!root) {
      return ['no Hotel']
    }
    const rootBox = root.getBoundingClientRect()
    const focusable = root.querySelectorAll<HTMLElement>(
      'a[href], button, input, select, textarea, [tabindex], [contenteditable="true"]'
    )
    const problems: string[] = []
    for (const element of focusable) {
      if (element.tabIndex < 0 || element.matches(':disabled')) {
        continue
      }
      if (element.closest('[hidden]') || element.getClientRects().length === 0) {
        continue
      }
      const box = element.getBoundingClientRect()
      const style = getComputedStyle(element)
      const name =
        element.getAttribute('aria-label') ?? element.textContent?.trim().slice(0, 40) ?? ''
      const clipped =
        element.closest('.sr-only') !== null ||
        style.clip === 'rect(0px, 0px, 0px, 0px)' ||
        style.clipPath === 'inset(50%)'
      const outside =
        box.right <= rootBox.left ||
        box.left >= rootBox.right ||
        box.bottom <= rootBox.top ||
        box.top >= rootBox.bottom
      if (
        clipped ||
        outside ||
        box.width < 4 ||
        box.height < 4 ||
        style.visibility === 'hidden' ||
        style.opacity === '0'
      ) {
        problems.push(`${element.tagName.toLowerCase()} "${name}"`)
      }
    }
    return problems
  }, HOTEL)
}

/** Scroll a box with the mouse wheel to its end, then report whether `text` is inside its visible area. */
export async function wheelToEndShows(page: Page, box: Locator, text: string): Promise<boolean> {
  const bounds = await box.boundingBox()
  if (!bounds) {
    return false
  }
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2)
  for (let i = 0; i < 40; i += 1) {
    const atEnd = await box.evaluate(
      (element) => element.scrollTop + element.clientHeight >= element.scrollHeight - 1
    )
    if (atEnd) {
      break
    }
    await page.mouse.wheel(0, 240)
  }
  return box.evaluate((element, wanted) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
    const view = element.getBoundingClientRect()
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const at = node.textContent?.indexOf(wanted) ?? -1
      if (at < 0) {
        continue
      }
      const range = document.createRange()
      range.setStart(node, at)
      range.setEnd(node, at + wanted.length)
      const rect = range.getBoundingClientRect()
      return rect.top >= view.top - 1 && rect.bottom <= view.bottom + 1 && rect.height > 0
    }
    return false
  }, text)
}
