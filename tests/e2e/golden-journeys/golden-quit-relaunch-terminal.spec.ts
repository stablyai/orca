import { expect, test } from '@stablyai/playwright-test'
import { createRestartSession } from '../desktop/electron-fixtures/orca-restart'
import { execInTerminal } from '../terminal/layout/terminal-pane-operations'
import { discoverActivePtyId } from '../terminal/input/terminal-active-pane'
import { getTerminalContent } from '../terminal/layout/terminal-pane-identity'
import {
  bootstrapFirstLaunch,
  bootstrapRestoredLaunch
} from '../terminal/retention/terminal-restart-persistence'
import { createSeededTestRepo } from '../workspaces/repository-fixtures/seeded-test-repo'
import { cleanupTestRepository } from '../global-teardown'

const LINES = 600
const COMMAND = `node -e "for(let i=1;i<=${LINES};i++)console.log('Q72-LINE-'+i);console.log('Q72-PID-'+process.pid);let n=0;setInterval(()=>console.log('Q72-TICK-'+(++n)),250)"`

const numbersAfter = (content: string, marker: string): number[] =>
  [...content.matchAll(new RegExp(`${marker}-(\\d+)`, 'g'))].map((match) => Number(match[1]))

test('@golden quit and relaunch keeps the running process and its scrollback', async (// oxlint-disable-next-line no-empty-pattern -- Owns its app launches through a restart session.
{}, testInfo) => {
  // Two app launches and 600 output lines exceed the default timeout.
  test.setTimeout(180_000)
  const repoPath = createSeededTestRepo({ publishPath: false })
  const session = createRestartSession(testInfo)
  let currentApp: Awaited<ReturnType<typeof session.launch>>['app'] | undefined
  try {
    const first = await session.launch()
    currentApp = first.app
    const { worktreeId, ptyId } = await bootstrapFirstLaunch(first.page, repoPath)
    await execInTerminal(first.page, ptyId, COMMAND)
    const read = (page: typeof first.page) => getTerminalContent(page, 200_000)
    await expect
      .poll(async () => numbersAfter(await read(first.page), 'Q72-TICK').length, {
        timeout: 30_000
      })
      .toBeGreaterThan(2)
    const before = await read(first.page)
    const [pid] = numbersAfter(before, 'Q72-PID')
    const ticksBefore = numbersAfter(before, 'Q72-TICK').at(-1)!
    await session.close(first.app)
    currentApp = undefined
    expect(() => process.kill(pid, 0)).not.toThrow()

    const relaunchStart = Date.now()
    const second = await session.launch()
    currentApp = second.app
    const windowUp = Date.now()
    await bootstrapRestoredLaunch(second.page, worktreeId)
    await expect
      .poll(async () => numbersAfter(await read(second.page), 'Q72-TICK').at(-1) ?? 0, {
        timeout: 30_000,
        intervals: [50]
      })
      .toBeGreaterThan(ticksBefore + 1)
    console.log(
      `relaunch ms: process+window ${windowUp - relaunchStart}, window to live output ${Date.now() - windowUp}`
    )
    await second.page.screenshot({ path: testInfo.outputPath('restored.png') })

    expect(await discoverActivePtyId(second.page)).toBe(ptyId)
    const after = await read(second.page)
    const every = (length: number) => Array.from({ length }, (_, index) => index + 1)
    expect(numbersAfter(after, 'Q72-LINE')).toEqual(every(LINES))
    const ticks = numbersAfter(after, 'Q72-TICK')
    expect(ticks).toEqual(every(ticks.length))
    expect(numbersAfter(after, 'Q72-PID')).toEqual([pid])
    process.kill(pid)
  } finally {
    await session.dispose(currentApp)
    cleanupTestRepository(repoPath)
  }
})
