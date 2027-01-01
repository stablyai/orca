import { expect, test } from '@playwright/test'

test('preview tracks the rendered Kitty placeholder tile, not clipped or replaced placements', async ({
  page
}) => {
  test.setTimeout(90_000)
  await page.goto(
    '/fixtures.html?id=lib/pane-manager/terminal-rendering/kitty-placeholder-preview:unicodeCells',
    { waitUntil: 'domcontentloaded' }
  )
  const result = page.getByTestId('kitty-placeholder-result')
  await page.waitForFunction(
    () => {
      const state = document.documentElement.dataset.fixtureState
      return state === 'ready' || state === 'error'
    },
    undefined,
    { timeout: 30_000 }
  )
  const fixture = await page.evaluate(() =>
    document.documentElement.dataset.fixtureState === 'ready'
      ? 'ready'
      : document.documentElement.dataset.fixtureError || 'unknown fixture error'
  )
  expect(fixture).toBe('ready')
  const red = [228, 34, 59, 255]
  expect(JSON.parse(await result.innerText())).toEqual({
    painted: [red, red, [0, 0, 0, 0]],
    initial: [red, red, null],
    differentTile: false,
    stale: null,
    fresh: red,
    letterbox: [null, red, null],
    physical: [24, 55, 199, 255],
    storageCleared: true,
    visibleBeforePressure: [red, [24, 55, 199, 255], red],
    visibleAfterPressure: [red, [24, 55, 199, 255]],
    pressureEvictedImage: true,
    erasedPlacement: null
  })
})
