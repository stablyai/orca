// SCRATCH, never merged: Retry on a tab an older terminal service may hold
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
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
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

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

type Proc = { pid: number; ppid: number; name: string; args: string; terminal: boolean }
/** The whole process table, read from the system and not from Orca. */
function processTable(): Proc[] {
  if (process.platform === 'win32') {
    const json = execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-Command',
        'Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,CommandLine | ConvertTo-Json -Compress'
      ],
      { encoding: 'utf8', maxBuffer: 64e6 }
    )
    return (JSON.parse(json) as Record<string, string | number | null>[]).map((row) => ({
      pid: Number(row.ProcessId),
      ppid: Number(row.ParentProcessId),
      name: String(row.Name ?? ''),
      args: String(row.CommandLine ?? ''),
      terminal: true
    }))
  }
  return execFileSync('ps', ['-axww', '-o', 'pid=,ppid=,tty=,args='], {
    encoding: 'utf8',
    maxBuffer: 64e6
  })
    .split('\n')
    .flatMap((line) => {
      const match = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line)
      return match
        ? [
            {
              pid: Number(match[1]),
              ppid: Number(match[2]),
              name: path.basename(match[4].split(' ')[0]).replace(/^-/, ''),
              args: match[4],
              // A terminal's shell has a terminal device; Orca's own `sh -c` helpers have none.
              terminal: !/^\?+$/.test(match[3])
            }
          ]
        : []
    })
}
const SHELL = /^(bash|zsh|sh|fish|dash|powershell|pwsh|cmd)(\.exe)?$/i
/** Shells under these processes that still run three seconds later; short helper commands drop out. */
async function lastingShells(roots: number[]): Promise<Proc[]> {
  const once = (): Proc[] => {
    const table = processTable()
    const under = new Set(roots)
    for (let grew = true; grew;) {
      grew = false
      for (const proc of table) {
        if (!under.has(proc.pid) && under.has(proc.ppid)) {
          under.add(proc.pid)
          grew = true
        }
      }
    }
    return table.filter(
      (proc) =>
        under.has(proc.pid) && !roots.includes(proc.pid) && SHELL.test(proc.name) && proc.terminal
    )
  }
  const first = new Set(once().map((proc) => proc.pid))
  await wait(3000)
  return once().filter((proc) => first.has(proc.pid))
}

type Scenario = { name: string; oldDaemon: 'dead' | 'alive'; restart: boolean; reload: boolean }
const SCENARIOS: Scenario[] = [
  { name: 'A old dead, restart, Retry', oldDaemon: 'dead', restart: true, reload: false },
  { name: 'B old dead, no restart, Retry', oldDaemon: 'dead', restart: false, reload: false },
  { name: 'E old ALIVE, no restart, Retry', oldDaemon: 'alive', restart: false, reload: false },
  { name: 'F old ALIVE, restart, Retry', oldDaemon: 'alive', restart: true, reload: false },
  { name: 'G old ALIVE, window reloaded, Retry', oldDaemon: 'alive', restart: false, reload: true },
  {
    name: 'H old dead, window reloaded, restart, Retry',
    oldDaemon: 'dead',
    restart: true,
    reload: true
  }
]

for (const scenario of SCENARIOS) {
  test(scenario.name, async ({ browserName }, testInfo) => {
    void browserName
    test.setTimeout(480_000)
    fs.mkdirSync(OUT, { recursive: true })
    const tag = scenario.name[0]
    const note = (line: string) => say(`${tag} ${line}`)
    const marker = `SAVED-${tag}-${Date.now()}`
    const repo = createSeededTestRepo({ publishPath: false })
    const session = createRestartSession(testInfo)
    const daemonDir = path.join(session.userDataDir, 'daemon')
    const aside = path.join(session.userDataDir, 'daemon-aside')
    const daemonPids = new Set<number>()
    let log = ''
    let allLog = ''
    let app: Awaited<ReturnType<typeof session.launch>>['app'] | undefined
    let oldShell = 0
    say(`\n#### ${scenario.name} (${process.platform} ${process.arch})`)
    const launch = async () => {
      const launched = await session.launch({
        onStderr: (chunk) => {
          log += chunk
          allLog += chunk
        }
      })
      app = launched.app
      await waitForSessionReady(launched.page)
      return launched.page
    }
    const quit = async () => {
      await session.close(app!)
      app = undefined
    }
    const noteDaemons = () => {
      for (const dir of [daemonDir, aside]) {
        if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
          continue
        }
        for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.pid'))) {
          const pid = Number(JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')).pid)
          if (pid > 1 && alive(pid)) {
            daemonPids.add(pid)
          }
        }
      }
    }
    const state = async (page: Page, when: string) => {
      const toast = page.locator('[data-terminal-error-toast]').first()
      await expect(page.getByText('Retrying', { exact: false })).toHaveCount(0, { timeout: 60_000 })
      await wait(6000)
      const card = (await toast.isVisible())
        ? (await toast.innerText()).replaceAll('\n', ' / ')
        : 'none'
      const content = await getTerminalContent(page, 20000)
      noteDaemons()
      const roots = [app!.process().pid!, ...daemonPids]
      const shells = await lastingShells(roots)
      const main = log
        .split('\n')
        .filter((l) => l.includes('[proof]') || l.includes('STARTUP FAILED'))
      log = ''
      const result = {
        held: card.includes('An older terminal service'),
        stillHeld: card.includes('Still held'),
        saved: content.includes(marker),
        shells: shells.map((s) => s.pid)
      }
      note(
        `${when}: held=${result.held} "Still held"=${result.stillHeld} saved output=${result.saved} old shell alive=${alive(oldShell)} shells=${shells.length} [${shells.map((s) => `${s.pid}${s.pid === oldShell ? '=old' : ''} ${s.args.slice(0, 40)}`).join('; ')}]`
      )
      if (card !== 'none') {
        note(`   card: ${card.slice(-160)}`)
      }
      note(`   main: ${main.map((l) => l.slice(0, 150)).join(' | ') || 'nothing'}`)
      await page.screenshot({
        path: path.join(OUT, `${tag}-${when.replaceAll(/[^a-z0-9]+/gi, '-')}.png`)
      })
      return result
    }
    const retry = async (page: Page, when: string, clicks = 1) => {
      await closeCards(page)
      const button = page
        .locator('[data-terminal-error-toast]')
        .getByRole('button', { name: 'Retry', exact: true })
      if (!(await button.isVisible())) {
        note(`${when}: no Retry button`)
        return state(page, when)
      }
      await button.click({ timeout: 5000, clickCount: clicks })
      return state(page, when)
    }
    const works = async (page: Page, when: string) => {
      const pid = await shellPid(page).catch(() => 0)
      note(
        `${when}: typed command answered by shell ${pid || 'none'}${pid === oldShell ? ' = the old one' : ''}`
      )
      return pid
    }
    try {
      const first = await launch()
      await attachRepoAndOpenTerminal(first, repo)
      await waitForActiveWorktree(first)
      await ensureTerminalVisible(first)
      oldShell = await shellPid(first)
      await execInTerminal(first, await waitForActivePanePtyId(first), `echo ${marker}`)
      await wait(8000)
      // The counter must see the one real shell, or its later answers mean nothing.
      const control = await state(first, 'first session')
      expect(control.shells).toEqual([oldShell])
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
        daemonPids.clear()
      }
      expect(alive(oldShell)).toBe(scenario.oldDaemon === 'alive')
      fs.renameSync(daemonDir, aside)
      fs.writeFileSync(daemonDir, 'blocked')
      log = ''
      const page = await launch()
      await expect.poll(() => allLog.includes('STARTUP FAILED'), { timeout: 90_000 }).toBe(true)
      expect((await state(page, 'failed start')).held).toBe(true)
      if (scenario.reload) {
        await page.reload()
        await waitForSessionReady(page)
        expect((await state(page, 'after window reload')).held).toBe(true)
      }
      const blocked = await retry(page, 'Retry, folder unreadable', 2)
      expect(blocked.held && blocked.stillHeld).toBe(true)
      expect(blocked.shells).toEqual(scenario.oldDaemon === 'alive' ? [oldShell] : [])
      fs.rmSync(daemonDir)
      fs.renameSync(aside, daemonDir)
      if (scenario.oldDaemon === 'alive') {
        const readable = await retry(page, 'Retry, folder readable, no daemon here')
        expect(readable.shells).toEqual([oldShell])
        expect(readable.held).toBe(true)
      }
      if (scenario.restart) {
        const result = await page.evaluate(() => window.api.pty.management.restart())
        note(`restart: ${JSON.stringify(result)}; old shell alive=${alive(oldShell)}`)
        if (!result.success && 'adoptedNonce' in result) {
          const before = await retry(page, 'Retry, restart not confirmed')
          expect(before.shells).toEqual([oldShell])
          if (!before.held) {
            expect(await works(page, 'after that Retry')).toBe(oldShell)
          } else {
            const confirmed = await page.evaluate(
              (nonce) => window.api.pty.management.restart(nonce),
              result.adoptedNonce
            )
            note(
              `confirmed restart: ${JSON.stringify(confirmed)}; old shell alive=${alive(oldShell)}`
            )
            expect(alive(oldShell)).toBe(false)
          }
        }
      }
      if (scenario.oldDaemon === 'dead' || (scenario.restart && !alive(oldShell))) {
        const freed = await retry(
          page,
          scenario.restart ? 'Retry after restart' : 'Retry, folder readable, no restart'
        )
        expect(freed.held).toBe(false)
        expect(freed.shells).toHaveLength(1)
        if (scenario.restart) {
          expect(freed.saved).toBe(true)
        }
        expect(await works(page, 'after that Retry')).toBe(freed.shells[0])
      }
      const wasAlive = alive(oldShell)
      await quit()
      const again = await launch()
      const reopened = await state(again, 'after reopen')
      expect(reopened.held).toBe(false)
      expect(reopened.saved).toBe(true)
      expect(reopened.shells).toHaveLength(1)
      const pid = await works(again, 'after reopen')
      expect(pid).toBe(reopened.shells[0])
      if (wasAlive) {
        expect(pid).toBe(oldShell)
      }
      note('PASSED')
    } catch (error) {
      note(`FAILED ${String(error).slice(0, 700)}`)
      throw error
    } finally {
      fs.writeFileSync(path.join(OUT, `log-${tag}.txt`), allLog)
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
