import { expect } from '@stablyai/playwright-test'
import { writeFileSync } from 'node:fs'
import path from 'node:path'

const pill = '[data-native-chat-conversation-reference]'

async function previewRecovery(page, url) {
  await page.goto(url)
  const open = page.getByRole('button', { name: /Preview conversation.*Same title/ })
  const dialog = page.getByRole('dialog')
  await page.evaluate(() => {
    const api = window.api.aiVault
    const read = api.readConversationReference
    let attempt = 0
    api.readConversationReference = async (request) => {
      const page = await read(request)
      if (request.cursor) {
        throw new Error('The conversation or query changed.')
      }
      attempt++
      if (attempt === 2 || attempt === 4) {
        await new Promise((resolve) => window.addEventListener('release', resolve, { once: true }))
      }
      if (attempt === 2) {
        throw new Error('Access denied')
      }
      if (attempt === 1 || attempt === 4) {
        return { ...page, warnings: ['truncated'], nextCursor: 'old' }
      }
      page.messages[0].text = attempt === 3 ? 'Restored answer' : 'Other project'
      page.project = attempt === 3 ? 'restored' : 'different'
      return page
    }
  })
  await open.click()
  await expect(dialog).toContainText('Earlier conversation', { ignoreCase: true })
  await expect(dialog).toContainText('incomplete')
  await dialog.getByText('Load more').click()
  await expect(dialog.getByRole('alert')).toContainText('source changed')
  await expect(dialog).not.toContainText('source answer')
  await expect(dialog).not.toContainText('incomplete')
  await expect(dialog.getByText('Load more')).toHaveCount(0)
  await dialog.getByRole('button', { name: 'Retry', exact: true }).click()
  await expect(dialog).toContainText('Reading conversation')
  await page.evaluate(() => window.dispatchEvent(new Event('release')))
  await expect(dialog.getByRole('alert')).toContainText('Check your access')
  await dialog.getByRole('button', { name: 'Retry', exact: true }).click()
  await expect(dialog).toContainText('Restored answer')
  await dialog.getByRole('button', { name: 'Close', exact: true }).click()
  await open.click()
  await expect(dialog).toContainText('Reading conversation')
  await expect(dialog).not.toContainText('Restored answer')
  await page.evaluate(() => document.querySelector('[data-testid="switch-source"]').click())
  await expect(dialog).toContainText('Other project')
  await page.evaluate(async () => {
    window.dispatchEvent(new Event('release'))
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  })
  await expect(dialog).not.toContainText('source answer')
  await expect(dialog).not.toContainText('incomplete')
  await expect(dialog).toContainText('different')
  await expect(dialog.getByText('Load more')).toHaveCount(0)
  await dialog.getByRole('button', { name: 'Close', exact: true }).click()
}

async function delayCreation(page) {
  await page.evaluate(() => {
    const api = window.api.aiVault
    const original = api.createConversationReference
    api.createConversationReference = async (request) => {
      api.createConversationReference = original
      await new Promise((resolve) => window.addEventListener('create', resolve, { once: true }))
      return original(request)
    }
  })
  const source = page.getByTestId('history').locator('[draggable="true"]').first()
  await source.dragTo(page.getByRole('textbox'))
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeDisabled()
}

export async function checkLifecycle(app, page, url) {
  await previewRecovery(page, `${url}?tab=old`)
  const input = page.getByRole('textbox')
  await input.fill('Move this draft')
  await delayCreation(page)
  await page.getByText('Move pane', { exact: true }).click()
  await expect(input).toHaveText('Move this draft')
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeDisabled()
  await page.getByText('Switch tab', { exact: true }).click()
  await input.fill('Another draft')
  const second = app.waitForEvent('window')
  await app.evaluate(async ({ BrowserWindow }, href) => {
    const win = new BrowserWindow({
      show: false,
      width: 1100,
      height: 850,
      webPreferences: { backgroundThrottling: false }
    })
    await win.loadURL(href)
  }, `${url}?tab=second`)
  const other = await second
  await other.getByRole('textbox').fill('Another window')
  await other.getByText('Save drafts', { exact: true }).click()
  await expect(other.locator('body')).toHaveAttribute('data-saved', 'true')
  await page.getByText('Save drafts', { exact: true }).click()
  await page.evaluate(() => window.dispatchEvent(new Event('create')))
  await expect(page.locator('body')).toHaveAttribute('data-saved', 'true')
  await expect(input).toHaveText('Another draft')
  await expect(other.getByRole('textbox')).toHaveText('Another window')
  expect(
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().map((win) => [win.isVisible(), win.isFocused()])
    )
  ).toEqual([
    [false, false],
    [false, false]
  ])
  await page.goto(`${url}?tab=selection`)
  await input.fill('Keep my selection')
  await delayCreation(page)
  await input.press('ControlOrMeta+Home')
  await input.press('Shift+ArrowRight')
  await input.press('Shift+ArrowRight')
  const selected = () => page.evaluate(() => window.getSelection().toString())
  expect(await selected()).toBe('Ke')
  await page.evaluate(() => window.dispatchEvent(new Event('create')))
  await expect(input.locator(pill)).toHaveCount(1)
  expect(await selected()).toBe('Ke')
  await expect(input).toBeFocused()
  await expect(input).toContainText('Keep my selection')
  await input.press('ControlOrMeta+End')
  await delayCreation(page)
  await input.pressSequentially(' added later')
  await input.press('Shift+ArrowLeft')
  await input.press('Shift+ArrowLeft')
  expect(await selected()).toBe('er')
  await page.evaluate(() => window.dispatchEvent(new Event('create')))
  await expect(input.locator(pill)).toHaveCount(2)
  expect(await selected()).toBe('er')
  await expect(input).toContainText('added later')
  await expect(input).toBeFocused()
  await delayCreation(page)
  const away = page.getByTestId('switch-source')
  await away.click()
  await expect(away).toBeFocused()
  await page.evaluate(() => window.dispatchEvent(new Event('create')))
  await expect(input.locator(pill)).toHaveCount(3)
  await expect(away).toBeFocused()
  await expect(input).toContainText('added later')
  await page.getByText('Save drafts', { exact: true }).click()
  await expect(page.locator('body')).toHaveAttribute('data-saved', 'true')
}

export async function checkRestart(app, url, output) {
  const page = await app.firstWindow()
  page.setDefaultTimeout(15000)
  const input = page.getByRole('textbox')
  for (const [tab, text] of [
    ['old', ''],
    ['other', 'Another draft'],
    ['second', 'Another window']
  ]) {
    await page.goto(`${url}?tab=${tab}`)
    await expect(input).toHaveText(text)
    await expect(input.locator(pill)).toHaveCount(0)
  }
  await page.goto(`${url}?tab=new&zh`)
  await expect(input).toContainText('Move this draft')
  await expect(input.locator(pill)).toHaveCount(1)
  await page.setViewportSize({ width: 390, height: 720 })
  await input.locator(pill).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('这里仅供预览')
  await expect(dialog).toContainText('Claude')
  await expect(dialog).toContainText('example')
  await expect(dialog).toContainText('第 1–1 条消息')
  expect(await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true)
  const cdp = await page.context().newCDPSession(page)
  const shot = await cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true })
  writeFileSync(path.join(output, 'preview-zh.png'), Buffer.from(shot.data, 'base64'))
  expect(
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().every((win) => !win.isVisible() && !win.isFocused())
    )
  ).toBe(true)
}
