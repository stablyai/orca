import { expect, test } from '@playwright/test'
import { build, type BuildOptions } from 'esbuild'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } })

let script: string
test.beforeAll(async () => {
  // A full page-build bundle; slower CI runners need more than the default 30 s.
  test.setTimeout(120_000)
  const pageBuild = resolve(
    __dirname,
    '../../config/scripts/build/mobile-web-app/build-mobile-web-app-bundle.mjs'
  )
  const { mobileWebAppBuildOptions } = await import(pathToFileURL(pageBuild).href)
  const base: BuildOptions = mobileWebAppBuildOptions([])
  const bundle = await build({
    ...base,
    entryPoints: [
      resolve(__dirname, '../../mobile/src/session/phone-hidden-live-field.test-fixture.ts')
    ],
    format: 'iife',
    splitting: false,
    write: false,
    plugins: base.plugins?.filter((plugin) => plugin.name !== 'orca-route-manifest'),
    loader: { ...base.loader, '.png': 'dataurl', '.svg': 'dataurl', '.woff2': 'dataurl' },
    logLevel: 'warning'
  })
  script = bundle.outputFiles.find((file) => file.path.endsWith('.js'))!.text
})

// The phone toolbar hides the terminal's live field; Android keyboards must still type into it in order.
test('the phone terminal hidden live field receives Android keyboard text in order', async ({
  page,
  context
}) => {
  await page.setContent(
    `<meta name="viewport" content="width=device-width, initial-scale=1"><body style="margin:0"><div id="root" style="position:relative;height:120px"></div></body>`
  )
  await page.addScriptTag({ content: script })
  const field = page.getByLabel('Live terminal input')
  await field.focus()

  // One Android keyboard pattern: compose each letter, then commit it, with no key events.
  const cdp = await context.newCDPSession(page)
  for (const letter of 'abc') {
    await cdp.send('Input.imeSetComposition', {
      text: letter,
      selectionStart: 1,
      selectionEnd: 1
    })
    await cdp.send('Input.insertText', { text: letter })
  }
  await expect(field).toHaveValue('abc')
  // A zero-width input keeps its caret at 0, so each committed letter lands before the last.
  expect((await field.boundingBox())?.width).toBeGreaterThan(0)
  await page.keyboard.press('Backspace')
  await expect(field).toHaveValue('ab')
  const received = await page.evaluate(
    () => (globalThis as unknown as { liveInputTexts: string[] }).liveInputTexts
  )
  expect(received.at(-2)).toBe('abc')
  expect(received.at(-1)).toBe('ab')
})
