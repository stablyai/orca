import { expect } from '@stablyai/playwright-test'
import { test } from './codex-demo-chat'

test('After a switch to a model without the picked level, chat shows the level that runs', async ({
  codexChat
}) => {
  const { page, picker, send, pickModel, stopCentre, showsLevel } = codexChat
  await send()

  await picker.click()
  await pickModel('demo-seven')
  await page.mouse.click(...(await stopCentre('persistent')))
  await showsLevel('persistent', 7)
  await page.keyboard.press('Escape')
  expect(await send()).toEqual({ model: 'demo-seven', effort: 'persistent' })

  await picker.click()
  await pickModel('demo-six')
  await showsLevel('low', 6)
  await page.keyboard.press('Escape')
  // The picker used to go wrong only once a message had run on the new model.
  for (let message = 0; message < 2; message += 1) {
    expect(await send()).toEqual({ model: 'demo-six', effort: 'low' })
    await expect(picker).toHaveAccessibleName(/^demo-six Low\b/)
    await picker.click()
    await showsLevel('low', 6)
    await page.keyboard.press('Escape')
  }
})
