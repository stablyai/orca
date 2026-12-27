import { expect } from '@stablyai/playwright-test'
import { test } from './codex-demo-chat'

const SWITCHES = [
  { picked: 'persistent', model: 'demo-six', levels: 6, before: 'low', runs: 'low', label: 'Low' },
  // XHigh is not this model's default, so only the running level can put it on screen.
  { picked: 'max', model: 'demo-four', levels: 4, before: 'medium', runs: 'xhigh', label: 'XHigh' }
]

for (const { picked, model, levels, before, runs, label } of SWITCHES) {
  test(`After a switch from ${picked} to a model without it, chat shows ${runs}, the level that runs`, async ({
    codexChat
  }) => {
    const { page, picker, send, pickModel, stopCentre, showsLevel } = codexChat
    await send()

    await picker.click()
    await pickModel('demo-seven')
    await page.mouse.click(...(await stopCentre(picked)))
    await showsLevel(picked, 7)
    await page.keyboard.press('Escape')
    expect(await send()).toEqual({ model: 'demo-seven', effort: picked })

    await picker.click()
    await pickModel(model)
    await showsLevel(before, levels)
    await page.keyboard.press('Escape')
    // The picker used to go wrong only once a message had run on the new model.
    for (let message = 0; message < 2; message += 1) {
      expect(await send()).toEqual({ model, effort: runs })
      await expect(picker).toHaveAccessibleName(new RegExp(`^${model} ${label}\\b`))
      await picker.click()
      await showsLevel(runs, levels)
      await page.keyboard.press('Escape')
    }
  })
}
