// SCRATCH, never merged: the tab from the last session after a failed daemon start
import fs from 'node:fs'
import path from 'node:path'
import { expect, test, type Page } from '@stablyai/playwright-test'
import { attachRepoAndOpenTerminal, createRestartSession } from '../electron-fixtures/orca-restart'
import { cleanupE2EDaemons } from '../electron-fixtures/electron-process-shutdown'
import {
  ensureTerminalVisible,
  waitForActiveWorktree,
  waitForSessionReady
} from '../renderer-probes/store'
import { createSeededTestRepo } from '../../workspaces/repository-fixtures/seeded-test-repo'
import { cleanupTestRepository } from '../../global-teardown'
import { waitForActivePanePtyId } from '../../terminal/input/terminal'
import { getTerminalContent } from '../../terminal/layout/terminal-pane-identity'
import { execInTerminal } from '../../terminal/layout/terminal-pane-operations'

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

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
const HELD = /could not start:[^\n]*/

const closeCards = async (page: Page) => {
  for (let i = 0; i < 5; i += 1) {
    for (const name of ['Not now', 'Got it', 'Dismiss setup scripts']) {
      const button = page.getByRole('button', { name, exact: true }).last()
      if (await button.isVisible()) {
        await button.click({ timeout: 3000 }).catch(() => undefined)
      }
    }
    await wait(1000)
  }
}

type Scenario = {
  name: string
  /** Folder: the daemon folder is a file, so it can't be listed. Token: listable, with the old daemon's records. */
  block: 'folder' | 'token'
  oldDaemon: 'dead' | 'alive'
  restart: boolean
}
const SCENARIOS: Scenario[] = [
  {
    name: 'A folder, old dead, restart then reopen',
    block: 'folder',
    oldDaemon: 'dead',
    restart: true
  },
  { name: 'B folder, old dead, reopen only', block: 'folder', oldDaemon: 'dead', restart: false },
  {
    name: 'C token, old dead, restart then reopen',
    block: 'token',
    oldDaemon: 'dead',
    restart: true
  },
  { name: 'D token, old dead, reopen only', block: 'token', oldDaemon: 'dead', restart: false },
  { name: 'E folder, old ALIVE, reopen only', block: 'folder', oldDaemon: 'alive', restart: false },
  { name: 'F folder, old ALIVE, restart', block: 'folder', oldDaemon: 'alive', restart: true }
]

for (const scenario of SCENARIOS.filter((s) => /^[AE]/.test(s.name))) {
  test(scenario.name, async ({ browserName }, testInfo) => {
    void browserName
    test.setTimeout(420_000)
    fs.mkdirSync(OUT, { recursive: true })
    const tag = scenario.name[0]
    const note = (line: string) => say(`${tag} ${line}`)
    const marker = `SAVED-${tag}-${Date.now()}`
    const repo = createSeededTestRepo({ publishPath: false })
    const session = createRestartSession(testInfo)
    const daemonDir = path.join(session.userDataDir, 'daemon')
    const aside = path.join(session.userDataDir, 'daemon-aside')
    let log = ''
    let app: Awaited<ReturnType<typeof session.launch>>['app'] | undefined
    let oldShell = 0
    say(`\n#### ${scenario.name} (${process.platform} ${process.arch})`)
    const launch = async () => {
      const launched = await session.launch({ onStderr: (chunk) => (log += chunk) })
      app = launched.app
      launched.page.on('console', (message) => {
        if (message.text().includes('[proof]')) {
          log += `\n${message.text()}\n`
        }
      })
      await waitForSessionReady(launched.page)
      return launched.page
    }
    const quit = async () => {
      await session.close(app!)
      app = undefined
    }
    const readTab = async (page: Page, when: string) => {
      await wait(8000)
      const from = log.length
      const toast = page.getByText('The terminal could not start', { exact: false }).first()
      const held = await toast.isVisible()
      const text = held ? (await toast.innerText()).match(HELD)?.[0] : 'none'
      const content = await getTerminalContent(page, 20000)
      note(
        `${when}: error=${text}; saved output shown=${content.includes(marker)}; old shell alive=${alive(oldShell)}`
      )
      await shot(page, `${tag}-${when.replaceAll(' ', '-')}`)
      void from
      return held
    }
    const proofLines = (when: string) => {
      const lines = [
        ...new Set(
          log.split('\n').filter((l) => l.includes('[proof]') || l.includes('STARTUP FAILED'))
        )
      ]
      note(`main process, ${when}: ${lines.map((l) => l.slice(0, 420)).join(' | ') || 'nothing'}`)
      log = ''
    }
    try {
      const first = await launch()
      await attachRepoAndOpenTerminal(first, repo)
      await waitForActiveWorktree(first)
      await ensureTerminalVisible(first)
      oldShell = await shellPid(first)
      const pty = await waitForActivePanePtyId(first)
      await execInTerminal(first, pty, `echo ${marker}`)
      await wait(8000)
      note(
        `first session: pty ${pty}, shell ${oldShell}, output there=${(await getTerminalContent(first)).includes(marker)}`
      )
      await quit()
      if (scenario.oldDaemon === 'dead') {
        // Put the record back: a crashed daemon leaves it behind, a clean stop removes it.
        const records = fs
          .readdirSync(daemonDir)
          .filter((f) => f.endsWith('.pid'))
          .map((f) => [path.join(daemonDir, f), fs.readFileSync(path.join(daemonDir, f), 'utf8')])
        await cleanupE2EDaemons(session.userDataDir)
        await wait(2000)
        for (const [file, content] of records) {
          fs.writeFileSync(file, content)
        }
      }
      note(`old shell alive=${alive(oldShell)}; folder: ${fs.readdirSync(daemonDir).join(' ')}`)
      if (scenario.block === 'folder') {
        fs.renameSync(daemonDir, aside)
        fs.writeFileSync(daemonDir, 'blocked')
      } else {
        const version = fs
          .readdirSync(daemonDir)
          .map((f) => /^daemon-v(\d+)\./.exec(f)?.[1])
          .find(Boolean)
        const token = `daemon-v${version}.token`
        fs.rmSync(path.join(daemonDir, token), { force: true })
        fs.mkdirSync(path.join(daemonDir, token, 'blocked'), { recursive: true })
      }
      const unblock = () => {
        if (scenario.block === 'folder') {
          fs.rmSync(daemonDir)
          fs.renameSync(aside, daemonDir)
        } else {
          const token = fs.readdirSync(daemonDir).find((f) => /^daemon-v\d+\.token$/.test(f))!
          fs.rmSync(path.join(daemonDir, token), { recursive: true, force: true })
        }
      }
      let page = await launch()
      log = `${log}`
      await expect.poll(() => log.includes('STARTUP FAILED'), { timeout: 90_000 }).toBe(true)
      await readTab(page, 'failed start')
      proofLines('failed start')
      const failedTab = await waitForActivePanePtyId(page, 3000).catch(() => 'no terminal')
      note(`tab during the failed start: ${failedTab}`)
      unblock()
      const retry = async (when: string) => {
        await closeCards(page)
        const button = page.getByRole('button', { name: 'Retry', exact: true }).first()
        if (await button.isVisible()) {
          await button
            .click({ timeout: 5000 })
            .catch((e) => note(`retry click failed ${String(e).slice(0, 200)}`))
          const held = await readTab(page, when)
          note(
            `${when}: text ${(await page.getByText('Still held').isVisible()) ? '"Still held"' : 'no "Still held"'}`
          )
          proofLines(when)
          return held
        }
        note(`${when}: no Retry button`)
        return false
      }
      if (scenario.restart) {
        const result = await page.evaluate(() => window.api.pty.management.restart())
        note(`restart: ${JSON.stringify(result)}; old shell alive=${alive(oldShell)}`)
        await readTab(page, 'after restart')
        proofLines('after restart')
        if (!result.success && 'adoptedNonce' in result) {
          await retry('retry before confirming')
          const confirmed = await page.evaluate(
            (nonce) => window.api.pty.management.restart(nonce),
            result.adoptedNonce
          )
          note(
            `confirmed restart: ${JSON.stringify(confirmed)}; old shell alive=${alive(oldShell)}`
          )
        }
        await retry('retry after restart')
      } else if (scenario.oldDaemon === 'alive') {
        await retry('retry with old daemon alive and no daemon here')
      }
      await quit()
      page = await launch()
      await readTab(page, 'after reopen')
      proofLines('after reopen')
      const shell = await shellPid(page).catch(() => 0)
      note(
        `after reopen: working shell=${shell > 0}, same process as before=${shell === oldShell}, old shell alive=${alive(oldShell)}`
      )
    } catch (error) {
      note(`ENDED EARLY ${String(error).slice(0, 600)}`)
      throw error
    } finally {
      fs.writeFileSync(path.join(OUT, `log-${tag}.txt`), log)
      if (app) {
        await session.close(app)
      }
      if (fs.existsSync(daemonDir) && fs.statSync(daemonDir).isFile()) {
        fs.rmSync(daemonDir)
      }
      if (fs.existsSync(aside) && !fs.existsSync(daemonDir)) {
        fs.renameSync(aside, daemonDir)
      }
      await session.dispose()
      await cleanupTestRepository(repo)
    }
  })
}
