import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, test } from '@stablyai/playwright-test'
import {
  attachRepoAndOpenTerminal,
  createRestartSession
} from '../desktop/electron-fixtures/orca-restart'
import { waitForActiveWorktree, waitForSessionReady } from '../desktop/renderer-probes/store'
import { seededRepoPathOrSkip } from '../terminal/retention/terminal-restart-persistence'

const STUB_SCRIPT = path.join(process.cwd(), 'tests', 'e2e', 'fixtures', 'structured-pi-stub.cjs')

function createPiStubBin() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'orca-pi-keepalive-e2e-'))
  const binDir = path.join(dir, 'bin')
  const sessionDir = path.join(dir, 'sessions')
  const logFile = path.join(dir, 'pi-stub.jsonl')
  mkdirSync(binDir, { recursive: true })
  mkdirSync(sessionDir, { recursive: true })
  const isWin = process.platform === 'win32'
  const wrapperPath = path.join(binDir, isWin ? 'pi.cmd' : 'pi')
  const body = isWin
    ? `@echo off\r\n"${process.execPath}" "${STUB_SCRIPT}" "${logFile}" "${sessionDir}" %*\r\n`
    : `#!/bin/sh\nexec "${process.execPath}" "${STUB_SCRIPT}" "${logFile}" "${sessionDir}" "$@"\n`
  writeFileSync(wrapperPath, body)
  if (!isWin) {
    chmodSync(wrapperPath, 0o755)
  }
  return { dir, logFile, binDir, wrapperPath }
}

type StubEvent = { pid: number; event: string; confirmed?: boolean }

function readStubEvents(logFile: string): StubEvent[] {
  if (!existsSync(logFile)) {
    return []
  }
  return readFileSync(logFile, 'utf8')
    .trim()
    .split('\n')
    .filter(Boolean)
    .flatMap((line) => {
      const r: unknown = JSON.parse(line)
      if (
        typeof r === 'object' &&
        r !== null &&
        'pid' in r &&
        typeof r.pid === 'number' &&
        'event' in r &&
        typeof r.event === 'string'
      ) {
        const ok = 'confirmed' in r && typeof r.confirmed === 'boolean' ? r.confirmed : undefined
        return [{ pid: r.pid, event: r.event, confirmed: ok }]
      }
      return []
    })
}

test('Pi chat keeps running mid-text, mid-tool, and in a dialog across Orca restart', async (// oxlint-disable-next-line no-empty-pattern -- Owns its app launches through a restart session.
{}, testInfo) => {
  // Launches two Electron instances back-to-back with a live daemon relay hand-off between them.
  test.setTimeout(180_000)
  const repoPath = seededRepoPathOrSkip()
  const stub = createPiStubBin()
  const pathKey = Object.keys(process.env).find((key) => key.toLowerCase() === 'path') ?? 'PATH'
  const session = createRestartSession(testInfo, {
    [pathKey]: [stub.binDir, process.env[pathKey] ?? ''].filter(Boolean).join(path.delimiter)
  })
  let currentApp: Awaited<ReturnType<typeof session.launch>>['app'] | undefined
  try {
    const first = await session.launch()
    currentApp = first.app
    await attachRepoAndOpenTerminal(first.page, repoPath)
    await waitForSessionReady(first.page)
    await waitForActiveWorktree(first.page)
    await first.page.evaluate(async (wrapperPath) => {
      await window.__store?.getState().updateSettings({
        nativeChatProviders: { claude: true, codex: true, pi: true },
        defaultTuiAgent: 'pi',
        agentCmdOverrides: { pi: wrapperPath }
      })
    }, stub.wrapperPath)

    await first.page.getByRole('button', { name: 'New tab', exact: true }).first().click()
    await first.page.getByText('Pi', { exact: true }).first().click({ timeout: 30_000 })
    const chat = first.page.locator('[data-native-chat-root="true"]').last()
    await expect(chat).toBeVisible({ timeout: 30_000 })
    await chat.getByRole('textbox').click()
    await first.page.keyboard.type('run keepalive restart check')
    await chat.getByRole('button', { name: 'Send', exact: true }).click()

    await expect(chat).toContainText('Before restart text.', { timeout: 30_000 })
    await expect(chat).toContainText('keepalive.txt', { timeout: 30_000 })
    await expect(chat).toContainText('Apply keepalive edit?', { timeout: 30_000 })
    await expect(chat.getByRole('button', { name: 'Yes', exact: true })).toBeVisible({
      timeout: 30_000
    })

    const piPid = readStubEvents(stub.logFile).find((e) => e.event === 'start')?.pid
    expect(piPid).toBeDefined()
    expect(readStubEvents(stub.logFile).filter((e) => e.event === 'start')).toHaveLength(1)

    await session.close(first.app)
    currentApp = undefined

    const second = await session.launch()
    currentApp = second.app
    await waitForSessionReady(second.page)
    await waitForActiveWorktree(second.page)
    const restored = second.page.locator('[data-native-chat-root="true"]').last()
    await expect(restored).toBeVisible({ timeout: 30_000 })
    await expect(restored).toContainText('Before restart text.', { timeout: 30_000 })
    await expect(restored).toContainText('keepalive.txt', { timeout: 30_000 })
    await expect(restored).toContainText('Apply keepalive edit?', { timeout: 30_000 })
    const yesButton = restored.getByRole('button', { name: 'Yes', exact: true })
    await expect(yesButton).toBeVisible({ timeout: 30_000 })

    const afterReattach = readStubEvents(stub.logFile)
    expect(afterReattach.filter((e) => e.event === 'start').map((e) => e.pid)).toEqual([piPid])
    expect(afterReattach.filter((e) => e.event === 'prompt')).toHaveLength(1)

    await yesButton.click()
    await expect(restored).toContainText('Before restart text. After restart text.', {
      timeout: 30_000
    })
    await expect(yesButton).toBeHidden({ timeout: 30_000 })
    const finalEvents = readStubEvents(stub.logFile)
    expect(finalEvents.filter((e) => e.event === 'start').map((e) => e.pid)).toEqual([piPid])
    expect(finalEvents.filter((e) => e.event === 'prompt')).toHaveLength(1)
    expect(
      finalEvents.filter((e) => e.event === 'dialog_response' && e.pid === piPid && e.confirmed)
    ).toHaveLength(1)
  } finally {
    await session.dispose(currentApp)
    rmSync(stub.dir, { recursive: true, force: true })
  }
})
