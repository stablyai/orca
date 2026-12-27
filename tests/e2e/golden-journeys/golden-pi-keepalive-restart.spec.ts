import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, test } from '@stablyai/playwright-test'
import {
  attachRepoAndOpenTerminal,
  createRestartSession
} from '../desktop/electron-fixtures/orca-restart'
import {
  ensureTerminalVisible,
  waitForActiveWorktree,
  waitForSessionReady
} from '../desktop/renderer-probes/store'
import { createSeededTestRepo } from '../workspaces/repository-fixtures/seeded-test-repo'
import { cleanupTestRepository } from '../global-teardown'

const STUB = path.join(process.cwd(), 'tests', 'e2e', 'fixtures', 'structured-pi-stub.cjs')

function createPiStubBin() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-pi-keepalive-e2e-'))
  const binDir = path.join(dir, 'bin')
  const sessions = path.join(dir, 'sessions')
  const logFile = path.join(dir, 'pi-stub.jsonl')
  fs.mkdirSync(binDir, { recursive: true })
  fs.mkdirSync(sessions, { recursive: true })
  const isWin = process.platform === 'win32'
  const wrapperPath = path.join(binDir, isWin ? 'pi.cmd' : 'pi')
  const cmd = `"${process.execPath}" "${STUB}" "${logFile}" "${sessions}"`
  const body = isWin ? `@echo off\r\n${cmd} %*\r\n` : `#!/bin/sh\nexec ${cmd} "$@"\n`
  fs.writeFileSync(wrapperPath, body)
  if (!isWin) {
    fs.chmodSync(wrapperPath, 0o755)
  }
  return { dir, logFile, binDir, wrapperPath, sessions }
}

type StubEvent = { pid: number; event: string; confirmed?: boolean; message?: string }

function readStubEvents(logFile: string): StubEvent[] {
  const raw = fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8').trim() : ''
  return raw
    .split('\n')
    .filter(Boolean)
    .flatMap((line) => {
      const r: unknown = JSON.parse(line)
      if (
        typeof r === 'object' &&
        r !== null &&
        'pid' in r &&
        'event' in r &&
        typeof r.pid === 'number' &&
        typeof r.event === 'string'
      ) {
        const ok = 'confirmed' in r && typeof r.confirmed === 'boolean' ? r.confirmed : undefined
        const message = 'message' in r && typeof r.message === 'string' ? r.message : undefined
        return [{ pid: r.pid, event: r.event, confirmed: ok, message }]
      }
      return []
    })
}

test('Pi chat keeps running mid-text, mid-tool, and in a dialog across Orca restart', async (// oxlint-disable-next-line no-empty-pattern -- Owns its app launches through a restart session.
{}, testInfo) => {
  // Launches two Electron instances back-to-back with a live daemon relay hand-off between them.
  test.setTimeout(180_000)
  const repoPath = createSeededTestRepo({ publishPath: false })
  const stub = createPiStubBin()
  const pathKey = Object.keys(process.env).find((key) => key.toLowerCase() === 'path') ?? 'PATH'
  const session = createRestartSession(testInfo, {
    [pathKey]: [stub.binDir, process.env[pathKey] ?? ''].filter(Boolean).join(path.delimiter)
  })
  let currentApp: Awaited<ReturnType<typeof session.launch>>['app'] | undefined
  try {
    const first = await session.launch()
    currentApp = first.app
    await waitForSessionReady(first.page)
    await attachRepoAndOpenTerminal(first.page, repoPath)
    await waitForActiveWorktree(first.page)
    await ensureTerminalVisible(first.page)
    await first.page.evaluate(async (wrapperPath) => {
      await window.__store?.getState().updateSettings({
        nativeChatProviders: { claude: true, codex: true, pi: true },
        defaultTuiAgent: 'pi',
        agentCmdOverrides: { pi: `"${wrapperPath}"` }
      })
    }, stub.wrapperPath)

    const T = { timeout: 30_000 }
    const F = { force: true }
    await first.page.getByRole('button', { name: 'New tab', exact: true }).last().click(F)
    const piItem = first.page.getByRole('menuitem', { name: /^Pi(?:\s|$)/i }).first()
    await expect(piItem).toBeVisible(T)
    await piItem.click(F)
    const chat = first.page.locator('[data-native-chat-root="true"]').last()
    await expect(chat).toBeVisible(T)
    await chat.getByRole('textbox').click(F)
    await first.page.keyboard.type('run keepalive restart check')
    await chat.getByRole('button', { name: 'Send', exact: true }).click(F)

    const assertMidTurn = async (root: typeof chat) => {
      await expect(root).toContainText('Before restart text.', T)
      await expect(root).toContainText('keepalive.txt', T)
      await expect(root).toContainText('Apply keepalive edit?', T)
      await expect(root.getByRole('button', { name: 'Yes', exact: true })).toBeVisible(T)
    }
    await assertMidTurn(chat)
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
    await expect(restored).toBeVisible(T)
    await assertMidTurn(restored)
    const yesButton = restored.getByRole('button', { name: 'Yes', exact: true })
    const assertSingleRun = () => {
      const ev = readStubEvents(stub.logFile)
      expect(ev.filter((e) => e.event === 'start').map((e) => e.pid)).toEqual([piPid])
      expect(ev.filter((e) => e.event === 'prompt')).toHaveLength(1)
      return ev
    }
    assertSingleRun()
    await yesButton.click(F)
    await expect(restored).toContainText('Before restart text. After restart text.', T)
    await expect(yesButton).toBeHidden(T)
    const ok = assertSingleRun().filter(
      (e) => e.event === 'dialog_response' && e.pid === piPid && e.confirmed
    )
    expect(ok).toHaveLength(1)

    const send = async (text: string) => {
      await restored.getByRole('textbox').click()
      await second.page.keyboard.insertText(text)
      await second.page.keyboard.press('Enter')
    }
    const prompts = () =>
      readStubEvents(stub.logFile)
        .filter((event) => event.event === 'prompt')
        .map((event) => event.message)
    await expect(restored.locator('[data-native-chat-critical-action="stop"]')).toBeHidden()
    await send('Start the queue check')
    await expect(restored).toContainText('Ready for follow-ups')
    const cards = restored.locator('[data-queued-message-id]')
    await send('Check the first draft')
    await expect(cards).toHaveCount(1)
    await send('Check the second draft')
    await expect(cards).toHaveCount(2)
    fs.writeFileSync(path.join(stub.sessions, 'release-limit'), 'ready')
    const limit = restored.locator('[data-native-chat-usage-card]')
    await expect(limit).toContainText('Account limit hit')
    const queuedSend = cards
      .filter({ hasText: 'Check the second draft' })
      .getByRole('button', { name: 'Send', exact: true })
    await expect(queuedSend).toBeDisabled()

    const positions = async (phase: string) => {
      const result = await restored.evaluate((root) => {
        const buttons = [...root.querySelectorAll('button')].filter(
          (b) => b.getClientRects().length
        )
        const x = (name: string) =>
          buttons.find((b) => b.textContent?.trim() === name)?.getBoundingClientRect().x ?? null
        return {
          header: buttons.find((b) => /^(Paused|\d+ queued)/.test(b.textContent ?? ''))
            ?.textContent,
          resume: x('Resume'),
          clear: x('Clear all'),
          width: root.getBoundingClientRect().width
        }
      })
      console.log('Queue observation', phase, JSON.stringify(result))
    }
    const firstReset = await limit.innerText()
    await positions('before')
    await send('Retry while limited')
    await expect.poll(prompts).toContain('Retry while limited')
    await expect(restored.getByText('Retry while limited', { exact: true })).toBeVisible()
    await positions('during')
    fs.writeFileSync(path.join(stub.sessions, 'release-retry'), 'ready')
    await expect(limit).toContainText('Account limit hit')
    await expect.poll(() => limit.innerText()).not.toBe(firstReset)
    await expect(queuedSend).toBeDisabled()
    await positions('after')

    await send('Leave this unanswered')
    await expect.poll(prompts).toContain('Leave this unanswered')
    await expect(queuedSend).toBeEnabled()
    await expect(limit).toBeVisible()
    await expect(cards).toHaveCount(2)
    expect(prompts()).not.toContain('Check the second draft')
    await queuedSend.click()
    await expect.poll(prompts).toContain('Check the second draft')
  } finally {
    await session.dispose(currentApp)
    cleanupTestRepository(repoPath)
    fs.rmSync(stub.dir, { recursive: true, force: true })
  }
})
