import { expect, test } from '@playwright/test'
import { bundleMobilePageFixture } from './mobile-page-fixture-bundle'

declare global {
  // Set by the fixture: the texts the field committed, in order.
  var liveInputCommits: string[]
}

test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } })

let script: string
test.beforeAll(async () => {
  // A full page-build bundle; slower CI runners need more than the default 30 s.
  test.setTimeout(120_000)
  script = await bundleMobilePageFixture(
    'mobile/src/session/phone-hidden-live-field.test-fixture.ts'
  )
})

// The phone toolbar hides the terminal's live field; a keyboard that composes each letter must still type in order.
test('the phone terminal hidden live field takes composed letters in order', async ({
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
  // A commit's last input event still reports composing; the field's compositionend reports the commit.
  const commits = await page.evaluate(() => globalThis.liveInputCommits)
  expect(commits).toEqual(['a', 'ab', 'abc', 'ab'])
})
