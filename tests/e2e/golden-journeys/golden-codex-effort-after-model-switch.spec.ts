import { expect } from '@stablyai/playwright-test'
import { test } from './codex-demo-chat'

test('A level the new model lacks shows the level that runs, and returns with its model', async ({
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

  await picker.click()
  await pickModel('demo-seven')
  await showsLevel('persistent', 7)
  await page.keyboard.press('Escape')
  await expect(picker).toHaveAccessibleName(/^demo-seven Persistent\b/)
  expect(await send()).toEqual({ model: 'demo-seven', effort: 'persistent' })
})
