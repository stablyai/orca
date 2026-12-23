import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { spawnProcess } from '@orca/process-host'
import { windowsPowerShellPath } from '@orca/process-host/windows-system-binary'
import { expect } from '@stablyai/playwright-test'
import { test } from '../desktop/electron-fixtures/orca-app'
import {
  configureGoldenStubAgent,
  getGoldenStubAgentLaunchEnv,
  GOLDEN_STUB_READY_MARKER
} from './golden-stub-agent'
import {
  ensureTerminalVisible,
  waitForActiveWorktree,
  waitForSessionReady
} from '../desktop/renderer-probes/store'
import { getTerminalContent } from '../terminal/layout/terminal-pane-identity'

test.use({ launchEnv: getGoldenStubAgentLaunchEnv() })

async function holdWriterLock(filename: string): Promise<() => Promise<void>> {
  const windows = process.platform === 'win32'
  const holder = spawnProcess({
    program: windows ? windowsPowerShellPath() : '/usr/bin/perl',
    args: windows
      ? [
          '-NoProfile',
          '-Command',
          "$l = [IO.File]::Open($env:ORCA_GOLDEN_LOCK, 'OpenOrCreate', 'ReadWrite', 'ReadWrite, Delete'); $l.Lock(0, 1); [Console]::Out.WriteLine('locked'); [void][Console]::In.ReadLine()"
        ]
      : [
          '-MFcntl=:flock',
          '-e',
          'open(my $l, "+>>", $ARGV[0]) or die; flock($l, LOCK_EX) or die; $| = 1; print "locked\\n"; <STDIN>',
          filename
        ],
    env: { ...process.env, LC_ALL: 'C', LANG: 'C', ORCA_GOLDEN_LOCK: filename },
    stdio: 'pipe'
  })
  const closed = new Promise<void>((resolve) => holder.once('close', () => resolve()))
  const line = await createInterface({ input: holder.stdout })[Symbol.asyncIterator]().next()
  if (line.value !== 'locked') {
    holder.stdin.end()
    await closed
    throw new Error('Could not hold the isolated Codex writer lock')
  }
  let released = false
  return async () => {
    if (released) {
      return
    }
    released = true
    holder.stdin.end()
    await closed
  }
}

test('history preserves an externally held Codex conversation and resumes after Retry @golden', async ({
  electronApp,
  orcaPage
}, testInfo) => {
  await orcaPage.setViewportSize({ width: 1280, height: 900 })
  await waitForSessionReady(orcaPage)
  await waitForActiveWorktree(orcaPage)
  await ensureTerminalVisible(orcaPage)
  await configureGoldenStubAgent(orcaPage)
  const home = await electronApp.evaluate(({ app }) => app.getPath('home'))
  const cwd = await orcaPage.evaluate(() => {
    const store = window.__store
    if (!store) {
      throw new Error('The isolated store is unavailable')
    }
    const state = store.getState()
    const workspace = state.activeWorktreeId
    const cwd = workspace ? state.getKnownWorktreeById(workspace)?.path : null
    if (!cwd) {
      throw new Error('The isolated workspace is unavailable')
    }
    return cwd
  })
  const sessionId = '0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5c'
  const title = 'Codex handover golden session'
  const codexHome = join(home, '.codex')
  const sessionDir = join(codexHome, 'sessions', '2026', '11', '29')
  const locksDir = join(codexHome, 'thread-writer-locks')
  await mkdir(sessionDir, { recursive: true })
  await mkdir(locksDir, { recursive: true })
  await writeFile(join(locksDir, '.coordination.lock'), '')
  await writeFile(
    join(sessionDir, `rollout-2026-11-29T12-00-00-${sessionId}.jsonl`),
    `${[
      { type: 'session_meta', payload: { id: sessionId, cwd } },
      {
        type: 'response_item',
        payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: title }] }
      },
      {
        type: 'response_item',
        payload: {
          type: 'message',
          role: 'assistant',
          content: [{ type: 'output_text', text: 'The previous turn is complete.' }]
        }
      }
    ]
      .map((entry) => JSON.stringify({ timestamp: '2026-11-29T12:00:00.000Z', ...entry }))
      .join('\n')}\n`
  )
  const release = await holdWriterLock(join(locksDir, `${sessionId}.lock`))
  try {
    await orcaPage.evaluate(() => {
      const store = window.__store
      if (!store) {
        throw new Error('The isolated store is unavailable')
      }
      const state = store.getState()
      state.setRightSidebarWidth(460)
      state.setRightSidebarTab('vault')
      state.setRightSidebarOpen(true)
    })
    const row = orcaPage.locator('div.group\\/session-row').filter({ hasText: title })
    await expect(row).toBeVisible({ timeout: 30_000 })
    const tabs = orcaPage.getByTestId('sortable-tab')
    const tabCount = await tabs.count()
    await row.hover()
    await row.getByTestId('ai-vault-session-resume').click()
    const refusal = orcaPage.locator('[data-sonner-toast]').filter({
      hasText: 'This conversation is open in another application. Close it there and retry.'
    })
    await expect(refusal).toBeVisible()
    await expect(tabs).toHaveCount(tabCount)
    await expect(refusal).toHaveAttribute('data-mounted', 'true')
    await refusal.evaluate(async (element) => {
      await Promise.all(
        (element.closest('[data-sonner-toaster]') ?? element)
          .getAnimations({ subtree: true })
          .map((animation) => animation.finished)
      )
    })
    await expect(refusal).toHaveCSS('opacity', '1')
    await expect(refusal).toBeInViewport({ ratio: 1 })
    const heldScreenshot = testInfo.outputPath('external-writer-held.png')
    await orcaPage.screenshot({ path: heldScreenshot })
    await testInfo.attach('external-writer-held', {
      path: heldScreenshot,
      contentType: 'image/png'
    })
    await release()
    await refusal.getByRole('button', { name: 'Retry', exact: true }).click()
    await expect
      .poll(() => getTerminalContent(orcaPage), { timeout: 30_000 })
      .toContain(GOLDEN_STUB_READY_MARKER)
    await expect(tabs).toHaveCount(tabCount + 1)
    await expect(refusal).toHaveCount(0)
    const resumedScreenshot = testInfo.outputPath('conversation-resumed-after-retry.png')
    await orcaPage.screenshot({ path: resumedScreenshot })
    await testInfo.attach('conversation-resumed-after-retry', {
      path: resumedScreenshot,
      contentType: 'image/png'
    })
  } finally {
    await release()
  }
})
