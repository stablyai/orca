import { expect, test } from '@playwright/test'

test('the captured terminal raster survives unrelated output but not identical-pixel replacement', async ({
  page
}) => {
  test.setTimeout(90_000)
  await page.goto(
    '/fixtures.html?id=lib/pane-manager/terminal-rendering/inline-image-identity:retainedRaster',
    { waitUntil: 'domcontentloaded' }
  )
  const red = [228, 34, 59, 255]
  const result = page.getByTestId('inline-image-result')
  await expect(result).not.toBeEmpty({ timeout: 30_000 })
  expect(JSON.parse(await result.innerText())).toEqual({
    before: red,
    previousRow: null,
    afterTrim: red,
    afterUnrelatedImage: red,
    presentWithoutCanvas: true,
    copyBlocked: true,
    materialized: red,
    replacementStillPresent: false,
    replaced: null,
    replacement: red
  })
})
