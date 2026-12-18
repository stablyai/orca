/**
 * A paired desktop watching a host terminal that is also on screen at the host: both xterms parse the
 * same output, but only one may answer a terminal query. A second reply reaches the program as typed
 * input after it stopped reading (#9156).
 */
import { writeFileSync } from 'node:fs'
import path from 'node:path'
import { expect, type Page } from '@stablyai/playwright-test'
import { test } from '../../desktop/electron-fixtures/topo-app'
import { parseRemoteRuntimePtyId } from '../../../../src/shared/remote-runtime/remote-runtime-pty-id'
import { focusActiveTerminalInput, waitForActivePanePtyId } from '../../terminal/input/terminal'
import {
  getTerminalContent,
  resolveActiveTabId
} from '../../terminal/layout/terminal-pane-identity'
import {
  createRuntimeDesktopPairingOffer,
  launchPairedElectronClient
} from './client-hosts/paired-electron-client'

// Sends DA1 three times in raw mode and prints how many replies each one got,
// or with `--key` waits for one modified F3 (ESC[1;2R) keypress in raw mode.
const PROBE = `
if (process.argv[2] === '--key') {
  let buf = ''
  process.stdin.setRawMode(true)
  process.stdout.write('KEY_READY\\n')
  const done = (out) => {
    clearTimeout(timer)
    process.stdin.setRawMode(false)
    process.stdout.write(out + '\\n')
    process.exit(0)
  }
  const timer = setTimeout(() => done('MOD_F3_GOT=' + Buffer.from(buf, 'latin1').toString('hex')), 5000)
  process.stdin.on('data', (chunk) => {
    buf += chunk.toString('latin1')
    if (buf.includes('\\x1b[1;2R')) done('MOD_F3_OK')
  })
  return
}
const counts = []
let replies = 0
process.stdin.setRawMode(true)
process.stdin.on('data', (chunk) => {
  replies += chunk.toString('latin1').split('\\x1b[?').length - 1
})
const ask = (left) => {
  replies = 0
  process.stdout.write('\\x1b[c')
  setTimeout(() => {
    counts.push(replies)
    if (left > 1) return ask(left - 1)
    process.stdin.setRawMode(false)
    process.stdout.write(process.argv[2] + '_REPLIES=' + counts.join(',') + '\\n')
    process.exit(0)
  }, 1500)
}
ask(3)
`

function quoteShellPath(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`
}

async function typeCommand(page: Page, command: string): Promise<void> {
  await focusActiveTerminalInput(page)
  await page.keyboard.insertText(command)
  await page.keyboard.press('Enter')
}

async function probeReplies(page: Page, probePath: string, label: string): Promise<string> {
  await typeCommand(page, `node ${quoteShellPath(probePath)} ${label}`)
  const pattern = new RegExp(`${label}_REPLIES=[\\d,]+`)
  await expect.poll(() => getTerminalContent(page), { timeout: 30_000 }).toMatch(pattern)
  return pattern.exec(await getTerminalContent(page))![0]
}

async function probeModifiedF3(page: Page, probePath: string): Promise<string> {
  await typeCommand(page, `node ${quoteShellPath(probePath)} --key`)
  await expect.poll(() => getTerminalContent(page), { timeout: 30_000 }).toContain('KEY_READY')
  await focusActiveTerminalInput(page)
  await page.keyboard.press('Shift+F3')
  const pattern = /MOD_F3_(?:OK|GOT=[0-9a-f]*)/
  await expect.poll(() => getTerminalContent(page), { timeout: 15_000 }).toMatch(pattern)
  return pattern.exec(await getTerminalContent(page))![0]
}

async function viewerPaneHandle(page: Page): Promise<string | null> {
  const tabId = await resolveActiveTabId(page)
  const ptyId = await page.evaluate(
    (id) => window.__paneManagers?.get(id ?? '')?.getPanes?.()[0]?.container.dataset.ptyId ?? '',
    tabId
  )
  return parseRemoteRuntimePtyId(ptyId)?.handle ?? null
}

test('a host terminal answers each query once while a paired desktop views it', async ({
  topoPage,
  testRepoPath
}, testInfo) => {
  // ConPTY answers DA1 itself, so the count would not show which Topo client replied.
  test.skip(process.platform === 'win32', 'ConPTY answers DA1 on Windows')
  // Two app launches, each allowed a cold start, plus five probes.
  test.setTimeout(300_000)
  await waitForActivePanePtyId(topoPage, 60_000)
  const worktreeId = await topoPage.evaluate(() => window.__store!.getState().activeWorktreeId!)
  const probePath = path.join(testRepoPath, '.topo-da1-probe.cjs')
  writeFileSync(probePath, PROBE)
  expect(await probeReplies(topoPage, probePath, 'ALONE')).toBe('ALONE_REPLIES=1,1,1')

  const client = await launchPairedElectronClient(
    await createRuntimeDesktopPairingOffer(topoPage),
    testInfo,
    'query-reply-single-answerer'
  )
  try {
    await expect
      .poll(
        () =>
          client.page.evaluate(
            (id) =>
              window.__store
                ?.getState()
                .allWorktrees()
                .some((w) => w.id === id) ?? false,
            worktreeId
          ),
        { timeout: 60_000 }
      )
      .toBe(true)
    await client.page.evaluate(
      ({ worktreeId, environmentId }) => {
        const state = window.__store!.getState()
        state.setActiveView('terminal')
        state.setActiveWorktree(worktreeId, `runtime:${environmentId}`)
      },
      { worktreeId, environmentId: client.environmentId }
    )
    await expect.poll(() => viewerPaneHandle(client.page), { timeout: 60_000 }).not.toBeNull()

    expect(await probeReplies(topoPage, probePath, 'VIEWED')).toBe('VIEWED_REPLIES=1,1,1')
    // Run from the viewer, the host's on-screen pane still answers once.
    expect(await probeReplies(client.page, probePath, 'FROM_VIEWER')).toBe(
      'FROM_VIEWER_REPLIES=1,1,1'
    )
    // User-typed Shift-F3 (ESC[1;2R) is byte-identical to CPR and must still reach the PTY.
    expect(await probeModifiedF3(client.page, probePath)).toBe('MOD_F3_OK')
    // With the host pane hidden, the viewer is the one that answers.
    await topoPage.evaluate((id) => {
      const state = window.__store!.getState()
      const other = state.allWorktrees().find((worktree) => worktree.id !== id)
      state.setActiveWorktree(other!.id)
    }, worktreeId)
    expect(await probeReplies(client.page, probePath, 'HOST_AWAY')).toBe('HOST_AWAY_REPLIES=1,1,1')
    await topoPage.evaluate((id) => window.__store!.getState().setActiveWorktree(id), worktreeId)
  } finally {
    await client.dispose()
  }
  // The host answers again once the viewer is gone.
  expect(await probeReplies(topoPage, probePath, 'LEFT')).toBe('LEFT_REPLIES=1,1,1')
})
