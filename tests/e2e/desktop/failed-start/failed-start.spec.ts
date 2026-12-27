// SCRATCH, never merged: the sidebar banner's own buttons after a failed daemon start
import fs from 'node:fs'
import path from 'node:path'
import { expect, test, type Page } from '@stablyai/playwright-test'
import { attachRepoAndOpenTerminal, createRestartSession } from '../electron-fixtures/orca-restart'
import { cleanupE2EDaemons } from '../electron-fixtures/electron-process-shutdown'
import { ensureTerminalVisible, waitForActiveWorktree, waitForSessionReady } from '../renderer-probes/store'
import { createSeededTestRepo } from '../../workspaces/repository-fixtures/seeded-test-repo'
import { cleanupTestRepository } from '../../global-teardown'
import { waitForActivePanePtyId } from '../../terminal/input/terminal'
import { execInTerminal } from '../../terminal/layout/terminal-pane-operations'
import { createTerminalTabFromMenu } from '../../terminal/layout/terminal-tab-menu'

const OUT = path.join(process.cwd(), 'proof')
const say = (line: string) => {
  fs.appendFileSync(path.join(OUT, 'proof.txt'), `${line}\n`)
  console.log(`PROOF ${line}`)
}
const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
let n = 0
async function shellPid(page: Page): Promise<number> {
  const file = path.join(OUT, `pid-${(n += 1)}.txt`)
  const ptyId = await waitForActivePanePtyId(page, 60_000)
  const command =
    process.platform === 'win32'
      ? `[IO.File]::WriteAllText('${file}', "$PID")`
      : `echo $$ > '${file}'`
  await expect
    .poll(
      async () => {
        await execInTerminal(page, ptyId, command)
        await new Promise((r) => setTimeout(r, 1000))
        return fs.existsSync(file) ? Number(fs.readFileSync(file, 'utf8').trim()) : 0
      },
      { timeout: 60_000 }
    )
    .toBeGreaterThan(1)
  return Number(fs.readFileSync(file, 'utf8').trim())
}
const shot = (page: Page, name: string) => page.screenshot({ path: path.join(OUT, `${name}.png`) })

const bannerText = 'New terminals end when Orca quits'
const unkept = (page: Page) =>
  page.evaluate(async () => (await window.api.pty.management.unkeptTerminals()).unkept)
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

test('banner buttons', async ({}, testInfo) => {
  test.setTimeout(900_000)
  fs.mkdirSync(OUT, { recursive: true })
  const repo = createSeededTestRepo({ publishPath: false })
  const session = createRestartSession(testInfo)
  const daemonDir = path.join(session.userDataDir, 'daemon')
  let log = ''
  let app: Awaited<ReturnType<typeof session.launch>>['app'] | undefined
  say(`${process.platform} ${process.arch}, ${process.env.PROOF_HEAD}`)
  const open = async () => {
    const from = log.length
    const launched = await session.launch({ onStderr: (chunk) => (log += chunk) })
    app = launched.app
    await waitForSessionReady(launched.page)
    await waitForActiveWorktree(launched.page)
    await ensureTerminalVisible(launched.page)
    await expect.poll(() => log.slice(from).includes('STARTUP FAILED'), { timeout: 90_000 }).toBe(true)
    expect(await unkept(launched.page)).toBe(true)
    return launched.page
  }
  const quit = async () => {
    await session.close(app!)
    app = undefined
  }
  const parts = (page: Page) => {
    const banner = page.locator('[data-sidebar-content-shell] section[role=alert]', { hasText: bannerText })
    return {
      banner,
      restart: banner.getByRole('button', { name: 'Restart service' }),
      dismiss: banner.getByRole('button', { name: 'Dismiss' }),
      dialog: page.getByRole('dialog').filter({ hasText: 'Restart the terminal service?' })
    }
  }
  // Promotion cards lie over the lower sidebar; close them as a user would.
  const closeCards = async (page: Page) => {
    for (let i = 0; i < 8; i += 1) {
      for (const name of ['Not now', 'Got it']) {
        const button = page.getByRole('button', { name, exact: true }).last()
        if (await button.isVisible()) {
          await button.click({ timeout: 3000 }).catch(() => undefined)
        }
      }
      const setup = page.getByRole('button', { name: 'Dismiss setup scripts' })
      if (await setup.isVisible()) {
        await setup.click({ timeout: 3000 }).catch(() => undefined)
      }
      await wait(1000)
    }
  }
  try {
    const first = await session.launch()
    app = first.app
    await waitForSessionReady(first.page)
    await attachRepoAndOpenTerminal(first.page, repo)
    await waitForActiveWorktree(first.page)
    await ensureTerminalVisible(first.page)
    await shellPid(first.page)
    await expect(parts(first.page).banner).toHaveCount(0)
    say('0 healthy start: no banner')
    await quit()
    await cleanupE2EDaemons(session.userDataDir)
    fs.rmSync(daemonDir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 })
    fs.writeFileSync(daemonDir, 'blocked')

    let page = await open()
    let ui = parts(page)
    await expect(ui.banner).toBeVisible({ timeout: 90_000 })
    await closeCards(page)
    await createTerminalTabFromMenu(page)
    const shell = await shellPid(page)
    await shot(page, '1-banner-light')
    await page.evaluate(() => window.__store!.getState().updateSettings({ theme: 'dark' }))
    await wait(1500)
    await shot(page, '1-banner-dark')
    await page.evaluate(() => window.__store!.getState().updateSettings({ theme: 'light' }))
    await ui.restart.click()
    await expect(ui.dialog).toContainText('Restarting ends everything running in your open terminals')
    await wait(1000)
    await shot(page, '1-confirmation')
    await ui.dialog.getByRole('button', { name: 'Cancel' }).click()
    await expect(ui.dialog).toHaveCount(0)
    await wait(3000)
    say(`1 cancel: shell alive ${alive(shell)}, banner visible ${await ui.banner.isVisible()}`)
    expect(alive(shell)).toBe(true)
    await expect(ui.banner).toBeVisible()

    await ui.restart.click()
    await ui.dialog.getByRole('button', { name: 'Restart', exact: true }).click()
    await expect(ui.dialog).toContainText('Couldn’t restart the terminal service.', { timeout: 90_000 })
    await wait(3000)
    await expect(ui.dialog).toBeVisible()
    await shot(page, '2-second-failure')
    await ui.dialog.getByRole('button', { name: 'Cancel' }).click()
    await expect(ui.dialog).toHaveCount(0)
    await wait(2000)
    say(`2 cause still there: error shown, dialog stayed open, banner after closing ${await ui.banner.isVisible()}`)
    await expect(ui.banner).toBeVisible()

    await closeCards(page)
    await ui.dismiss.click()
    await expect(ui.banner).toHaveCount(0)
    const marked = () =>
      page.evaluate(() =>
        [...document.querySelectorAll('[data-sidebar-content-shell] *')].some((e) => 'proofMark' in e)
      )
    await page.evaluate(() => {
      const search = [...document.querySelectorAll('[data-sidebar-content-shell] button')]
      search.forEach((e) => Object.assign(e, { proofMark: true }))
    })
    expect(await marked()).toBe(true)
    await page.evaluate(() => window.__store!.getState().setSidebarOpen(false))
    await expect.poll(marked).toBe(false)
    await page.evaluate(() => window.__store!.getState().setSidebarOpen(true))
    await expect(page.locator('[data-sidebar-content-shell]').getByText('main', { exact: true }).first()).toBeVisible()
    expect(await marked()).toBe(false)
    // Its own refresh on focus must not bring it back either.
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await wait(5000)
    say(`4 dismissed: sidebar mounted anew, still unkept ${await unkept(page)}, banners ${await ui.banner.count()}`)
    expect(await unkept(page)).toBe(true)
    await expect(ui.banner).toHaveCount(0)
    await shot(page, '4-dismissed-after-remount')
    await quit()

    page = await open()
    ui = parts(page)
    await expect(ui.banner).toBeVisible({ timeout: 90_000 })
    say('4 app started again, failed again: banner is back')
    await closeCards(page)
    fs.rmSync(daemonDir)
    await ui.restart.click()
    await ui.dialog.getByRole('button', { name: 'Restart', exact: true }).click()
    await expect(ui.dialog).toHaveCount(0, { timeout: 90_000 })
    await expect(ui.banner).toHaveCount(0, { timeout: 15_000 })
    say(`3 cause gone: dialog closed, banner gone, unkept ${await unkept(page)}`)
    expect(await unkept(page)).toBe(false)
    await wait(3000)
    await shot(page, '3-restarted')
    // Observation only: the tab from the last session, which never opened after the failed start.
    const issue = page.getByText('The terminal could not start', { exact: false }).first()
    say(`observed after the restart: tab from last session still shows its error ${await issue.isVisible()}`)
    const retry = page.getByRole('button', { name: 'Retry', exact: true }).first()
    if (await retry.isVisible()) {
      await retry.click({ timeout: 5000 }).catch(() => undefined)
      await wait(8000)
      say(`observed after Retry: error shown ${await issue.isVisible()}`)
      await shot(page, '3-after-retry')
    }
    await createTerminalTabFromMenu(page)
    const kept = await shellPid(page)
    await quit()
    await wait(5000)
    say(`3 new terminal alive after quit ${alive(kept)}`)
    expect(alive(kept)).toBe(true)
  } finally {
    fs.writeFileSync(path.join(OUT, 'app-log.txt'), log)
    if (app) {
      await session.close(app)
    }
    if (fs.existsSync(daemonDir) && fs.statSync(daemonDir).isFile()) {
      fs.rmSync(daemonDir)
    }
    await session.dispose()
    await cleanupTestRepository(repo)
  }
})
