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
  await expect(result).not.toBeEmpty({ timeout: 30_000 })
  const red = [228, 34, 59, 255]
  expect(JSON.parse(await result.innerText())).toEqual({
    painted: [red, red, [0, 0, 0, 0]],
    initial: [red, red, null],
    differentTile: false,
    stale: null,
    fresh: red,
    letterbox: [null, red, null],
    physical: [24, 55, 199, 255]
  })
})
