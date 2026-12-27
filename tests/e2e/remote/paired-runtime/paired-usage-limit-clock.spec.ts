import fs from 'node:fs'
import { computeAgentSessionPayloadFingerprint } from '../../../../src/shared/agent-session/lifecycle/operations/agent-session-mutation-envelope'
import os from 'node:os'
import path from 'node:path'
import { _electron as electron, expect } from '@stablyai/playwright-test'
import { RuntimeClient } from '../../../../src/cli/runtime/client'
import { test } from '../../desktop/electron-fixtures/orca-app'
import { getE2ECompletedOnboardingProfile } from '../../desktop/electron-fixtures/e2e-completed-onboarding-profile'
import { getOrcaElectronLaunchArgs } from '../../desktop/electron-fixtures/electron-launch-args'
import {
  cleanupE2EDaemons,
  stopServeElectronAppForE2E
} from '../../desktop/electron-fixtures/electron-process-shutdown'
import { isolatedServeProfile } from './client-hosts/orca-serve-cli-host'
import {
  launchPairedElectronClient,
  type PairedElectronClient
} from './client-hosts/paired-electron-client'

type ClockLog = typeof globalThis & {
  pairedSample?: { sessionId: string; hostNow: number; receivedAt: number }
}

function stubIn(dir: string) {
  const stub = path.join(dir, 'stub.cjs')
  const log = path.join(dir, 'events.jsonl')
  const bin = path.join(dir, process.platform === 'win32' ? 'pi.cmd' : 'pi')
  const source = fs.readFileSync(path.resolve('tests/e2e/fixtures/structured-pi-stub.cjs'), 'utf8')
  // The release file supplies the absolute host deadline instead of waiting an hour.
  fs.writeFileSync(
    stub,
    source.replace('Date.now() + 3_600_000', "Number(fs.readFileSync(release, 'utf8'))")
  )
  const command = `"${process.execPath}" "${stub}" "${log}" "${dir}"`
  fs.writeFileSync(
    bin,
    process.platform === 'win32'
      ? `@echo off\r\n${command} %*\r\n`
      : `#!/bin/sh\nexec ${command} "$@"\n`,
    { mode: 0o755 }
  )
  return { bin, log }
}

for (const [offset, input] of [
  [-300_000, 'mouse'],
  [300_000, 'mouse'],
  [300_000, 'keyboard']
] as const) {
  test(`paired queue follows host offset ${offset} via ${input}`, async ({
    testRepoPath
  }, testInfo) => {
    // Two cold Electron launches, pairing and a real host reset.
    test.setTimeout(210_000)
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'paired-clock-'))
    const profile = fs.mkdtempSync(path.join(dir, 'host-'))
    const { bin, log } = stubIn(dir)
    const { env } = isolatedServeProfile(profile, {
      NODE_ENV: 'development',
      ORCA_E2E_ENFORCE_SINGLE_INSTANCE_LOCK: '1',
      ORCA_E2E_HEADLESS: '1'
    })
    const key = Object.keys(env).find((name) => name.toLowerCase() === 'path') ?? 'PATH'
    env[key] = [dir, env[key]].join(path.delimiter)
    const account = getE2ECompletedOnboardingProfile()
    const settings = {
      nativeChatAutoContinueAfterUsageLimit: false,
      nativeChatAutoContinueAfterUsageLimitDefaultedOn: true,
      automaticAccountSwitching: false,
      nativeChatProviders: { claude: true, codex: true, pi: true },
      defaultTuiAgent: 'pi' as const,
      agentCmdOverrides: { pi: `"${bin}"` }
    }
    fs.writeFileSync(
      path.join(profile, 'orca-data.json'),
      JSON.stringify({
        ...account,
        settings: { ...account.settings, ...settings }
      })
    )
    const host = await electron.launch({
      args: [
        ...getOrcaElectronLaunchArgs(path.resolve('out/main/index.js'), false),
        '--serve',
        '--serve-json',
        '--serve-port',
        '0',
        '--serve-pairing-address',
        '127.0.0.1'
      ],
      env
    })
    let client: PairedElectronClient | undefined
    try {
      const stdout = host.process().stdout
      if (!stdout) {
        throw new Error('No serve stdout')
      }
      let text = ''
      const pairingUrl = await new Promise<string>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Missing pairing offer')), 90_000)
        stdout.on('data', (chunk: Buffer) => {
          text += chunk.toString('utf8')
          const match = /"url"\s*:\s*"(orca:\/\/[^"]+)"/.exec(text)
          if (match) {
            clearTimeout(timer)
            resolve(match[1])
          }
        })
      })
      const rpc = new RuntimeClient(profile, 10_000)
      const added = await rpc.call<{ repo: { id: string } }>('repo.add', {
        path: testRepoPath,
        kind: 'folder'
      })
      let worktreeId = ''
      await expect
        .poll(async () => {
          const listed = await rpc.call<{ worktrees: { id: string }[] }>('worktree.list', {
            repo: `id:${added.result.repo.id}`
          })
          worktreeId = listed.result.worktrees[0]?.id ?? ''
          return worktreeId
        })
        .not.toBe('')
      client = await launchPairedElectronClient({ pairingUrl }, testInfo, 'clock')
      const { page, environmentId, app } = client
      await app.evaluate(({ BrowserWindow }) => {
        const log: ClockLog = globalThis
        for (const { webContents } of BrowserWindow.getAllWindows()) {
          const send = webContents.send.bind(webContents)
          webContents.send = (channel, ...args) => {
            if (channel === 'runtimeEnvironments:subscriptionEvent') {
              const frame = args[0]?.response?.result
              if (frame?.sessionId && typeof frame.hostNow === 'number') {
                log.pairedSample = {
                  sessionId: frame.sessionId,
                  hostNow: frame.hostNow,
                  receivedAt: Date.now()
                }
              }
            }
            send(channel, ...args)
          }
        }
      })
      const sample = () =>
        app.evaluate(() => {
          const log: ClockLog = globalThis
          return log.pairedSample!
        })
      const timeout = { timeout: 30_000 }
      await expect
        .poll(
          () =>
            page.evaluate(
              (id) =>
                window
                  .__store!.getState()
                  .allWorktrees()
                  .some((w) => w.id === id),
              worktreeId
            ),
          timeout
        )
        .toBe(true)
      await page.evaluate(
        async (args) => {
          const state = window.__store!.getState()
          await state.updateSettings(args.settings)
          state.setActiveView('terminal')
          state.setActiveWorktree(args.worktreeId, `runtime:${args.environmentId}`)
        },
        { settings, worktreeId, environmentId }
      )
      await page.getByRole('button', { name: 'New tab', exact: true }).last().click(timeout)
      await page
        .getByRole('menuitem', { name: /^Pi(?:\s|$)/i })
        .first()
        .click(timeout)
      const chat = page.locator('[data-native-chat-root="true"]').last()
      const send = async (value: string) => {
        await chat.getByRole('textbox').click(timeout)
        await page.keyboard.insertText(value)
        await page.keyboard.press('Enter')
      }
      await send('Start the queue check')
      await expect(chat).toContainText('Ready for follow-ups', timeout)
      const message = `Review draft by ${input}`
      await send(message)
      const card = chat.locator('[data-queued-message-id]').filter({ hasText: message })
      await expect(card).toBeVisible(timeout)
      const queued = card.getByRole('button', { name: 'Send', exact: true })
      const received = () =>
        fs
          .readFileSync(log, 'utf8')
          .split('\n')
          .filter((line) => line.includes('"event":"prompt"') && line.includes(message)).length
      const reset = await host.evaluate((_, shift) => {
        const now = Date.now
        Date.now = () => now() + shift
        return Date.now() + 25_000
      }, offset)
      fs.writeFileSync(path.join(dir, 'release-limit'), String(reset))
      const limit = chat.locator('[data-native-chat-usage-card]')
      await expect(limit).toBeVisible({ timeout: 18_000 })
      const { sessionId, hostNow, receivedAt } = await sample()
      console.log('Paired sample before reset', hostNow, receivedAt)
      expect(Math.abs(hostNow - receivedAt - offset)).toBeLessThan(5000)
      const method = 'agentSession.queuedMessageSend'
      const fields = { messageId: await card.getAttribute('data-queued-message-id') }
      const envelope = {
        sessionId,
        clientOperationId: crypto.randomUUID(),
        expectedRuntimeFence: 1,
        payloadFingerprint: computeAgentSessionPayloadFingerprint({ method, sessionId, fields })
      }
      const probe = await rpc.call<unknown>(method, { envelope, ...fields })
      expect(probe.result).toMatchObject({
        ok: false,
        refusal: { details: { reason: 'usageLimitReached' } }
      })
      console.log('Host refused this card before reset for usageLimitReached', offset, input)
      await expect(queued).toBeDisabled({ timeout: 2000 })
      await expect(limit).toContainText('Account limit hit')
      expect(await host.evaluate(() => Date.now())).toBeLessThan(reset)
      expect(Date.now() < reset).toBe(offset > 0)
      expect(received()).toBe(0)
      console.log('Before host reset: Send disabled and no delivery', offset, input)
      await expect
        .poll(() => host.evaluate(() => Date.now()), { timeout: 32_000 })
        .toBeGreaterThanOrEqual(reset)
      const after = await sample()
      console.log('Paired sample after reset', after.hostNow, after.receivedAt)
      expect(after.sessionId).toBe(sessionId)
      await expect(queued).toBeEnabled({ timeout: 4000 })
      await expect(limit.getByRole('button', { name: 'Continue', exact: true })).toBeVisible()
      expect(Date.now() < reset).toBe(offset > 0)
      expect(received()).toBe(0)
      if (input === 'mouse') {
        await queued.click()
      } else {
        await queued.focus()
        await expect(queued).toBeFocused()
        await page.keyboard.press('Enter')
      }
      await expect.poll(received, timeout).toBe(1)
      console.log('After host reset: host stub received queued message once', offset, input)
    } finally {
      await client?.dispose()
      await stopServeElectronAppForE2E(host)
      await cleanupE2EDaemons(profile)
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
}
