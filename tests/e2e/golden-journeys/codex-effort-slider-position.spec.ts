import { expect } from '@stablyai/playwright-test'
import { test } from './codex-demo-chat'

/** Reads the controls now or, given a level count, on every frame from the next click until 400ms after that list shows. */
function readSpots(untilLevelCount: number | null): Promise<Record<string, number>[]> {
  // A control missing on any frame reads as NaN, which fails the comparison.
  const box = (selector: string) =>
    document.querySelector(selector)?.getBoundingClientRect() ?? {
      left: Number.NaN,
      top: Number.NaN,
      width: Number.NaN
    }
  const read = () => {
    const thumb = box('[data-effort-thumb]')
    const track = box('[data-option-id="effort"] [role="slider"]')
    const speed = box('[data-option-id="serviceTier"] button')
    return {
      thumbLeft: thumb.left,
      thumbTop: thumb.top,
      thumbWidth: thumb.width,
      trackLeft: track.left,
      trackTop: track.top,
      speedLeft: speed.left,
      speedTop: speed.top,
      speedWidth: speed.width
    }
  }
  if (untilLevelCount === null) {
    return Promise.resolve([read()])
  }
  const shown = `[data-option-id="effort"] [aria-valuemax="${untilLevelCount - 1}"]`
  return new Promise((resolve) => {
    const start = () => {
      const samples: ReturnType<typeof read>[] = []
      let shownAt = 0
      const sample = () => {
        samples.push(read())
        shownAt ||= document.querySelector(shown) ? performance.now() : 0
        if (shownAt && performance.now() - shownAt > 400) {
          resolve(samples)
        } else {
          requestAnimationFrame(sample)
        }
      }
      sample()
    }
    document.addEventListener('click', start, { capture: true, once: true })
  })
}

// Headful because a hidden window paints about once a second, too rarely to see a slide.
test('Effort slider and speed control stay put when switching models @headful', async ({
  codexChat
}) => {
  const { page, slider, picker, send, pickModel, stopCentre, showsLevel } = codexChat
  await send()
  await picker.click()
  await pickModel('demo-seven')
  await page.mouse.click(...(await stopCentre('high')))
  await showsLevel('high', 7)
  await expect(page.locator('[data-option-id="serviceTier"] [aria-haspopup="menu"]')).toHaveCount(0)

  for (const [model, levelCount] of [
    ['demo-six', 6],
    ['demo-seven', 7]
  ] as const) {
    await slider.evaluate((element) =>
      Promise.allSettled(element.getAnimations({ subtree: true }).map((item) => item.finished))
    )
    const [before] = await page.evaluate(readSpots, null)
    const watching = page.evaluate(readSpots, levelCount)
    await pickModel(model)
    const samples = await watching
    expect(samples.length, 'enough frames to catch a 180ms slide').toBeGreaterThan(10)
    await showsLevel('high', levelCount)
    samples.push(...(await page.evaluate(readSpots, null)))
    for (const [spot, value] of Object.entries(before)) {
      const drift = Math.max(...samples.map((sample) => Math.abs(sample[spot] - value)))
      expect(drift, `${spot} moved on the switch to ${model}`).toBeLessThanOrEqual(1)
    }
    const speedList = page.locator('[data-option-id="serviceTier"] [aria-haspopup="menu"]')
    await expect(speedList).toHaveCount(model === 'demo-six' ? 1 : 0)
  }
})
