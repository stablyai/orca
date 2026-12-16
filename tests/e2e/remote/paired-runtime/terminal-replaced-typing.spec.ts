/**
 * A paired desktop reopens on a server terminal that is gone: the server rebooted while the desktop
 * was closed, and came back after the desktop did. The pane attaches with its saved terminal and the
 * server binds the replacement; typing after that must reach the new shell, not stay held forever.
 */
import { createServer, type AddressInfo } from 'node:net'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { _electron as electron, expect, type Page } from '@stablyai/playwright-test'
import { test } from '../../desktop/electron-fixtures/orca-app'
import {
  cleanupE2EDaemons,
  stopServeElectronAppForE2E
} from '../../desktop/electron-fixtures/electron-process-shutdown'
import { getOrcaElectronLaunchArgs } from '../../desktop/electron-fixtures/electron-launch-args'
import { RuntimeClient } from '../../../../src/cli/runtime/client'
import { parseRemoteRuntimePtyId } from '../../../../src/shared/remote-runtime/remote-runtime-pty-id'
import { focusActiveTerminalInput } from '../../terminal/input/terminal'
import {
  getTerminalContent,
  resolveActiveTabId
} from '../../terminal/layout/terminal-pane-identity'
import { isolatedServeProfile } from './client-hosts/orca-serve-cli-host'
import { launchPairedElectronClient } from './client-hosts/paired-electron-client'

// A fixed port: the restarted server must answer at the address the desktop paired with.
async function freeLoopbackPort(): Promise<number> {
  const probe = createServer()
  await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a TCP server listening on a port returns AddressInfo.
  const { port } = probe.address() as AddressInfo
  await new Promise<void>((resolve) => probe.close(() => resolve()))
  return port
}

type ServeHost = { pairingUrl: string; stop: () => Promise<void> }

/** A headless `orca serve` host on a fixed port, launched like the CLI's Electron serve. */
async function startServe(env: NodeJS.ProcessEnv, port: number): Promise<ServeHost> {
  const mainPath = path.join(process.cwd(), 'out', 'main', 'index.js')
  const app = await electron.launch({
    args: [
      ...getOrcaElectronLaunchArgs(mainPath, false),
      '--serve',
      '--serve-json',
      '--serve-port',
      String(port),
      '--serve-pairing-address',
      '127.0.0.1'
    ],
    env: Object.fromEntries(
      Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined)
    )
  })
  try {
    const stdout = app.process().stdout
    if (!stdout) {
      throw new Error('orca serve has no stdout')
    }
    let text = ''
    const pairingUrl = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`orca serve not ready: ${text}`)), 120_000)
      stdout.on('data', (chunk: Buffer) => {
        text += chunk.toString('utf8')
        const match = /"url"\s*:\s*"(orca:\/\/[^"]+)"/.exec(text)
        if (match) {
          clearTimeout(timer)
          resolve(match[1])
        }
      })
    })
    return { pairingUrl, stop: () => stopServeElectronAppForE2E(app) }
  } catch (error) {
    await stopServeElectronAppForE2E(app).catch(() => undefined)
    throw error
  }
}

async function showServerTerminal(
  page: Page,
  environmentId: string,
  worktreeId: string
): Promise<void> {
  await expect
    .poll(
      () =>
        page.evaluate(
          (id) =>
            window.__store
              ?.getState()
              .allWorktrees()
              .some((worktree) => worktree.id === id) ?? false,
          worktreeId
        ),
      { timeout: 60_000 }
    )
    .toBe(true)
  await page.evaluate(
    ({ worktreeId, environmentId }) => {
      const state = window.__store!.getState()
      state.setActiveView('terminal')
      state.setActiveWorktree(worktreeId, `runtime:${environmentId}`)
    },
    { worktreeId, environmentId }
  )
}

async function paneHandle(page: Page): Promise<string | null> {
  const tabId = await resolveActiveTabId(page)
  const ptyId = await page.evaluate(
    (id) => window.__paneManagers?.get(id ?? '')?.getPanes?.()[0]?.container.dataset.ptyId ?? '',
    tabId
  )
  return parseRemoteRuntimePtyId(ptyId)?.handle ?? null
}

async function typeCommand(page: Page, command: string): Promise<void> {
  await focusActiveTerminalInput(page)
  await page.keyboard.insertText(command)
  await page.keyboard.press('Enter')
}

test('typing reaches the new shell after a paired desktop reopens on a replaced server terminal', async ({
  testRepoPath
}, testInfo) => {
  // Two server launches and two desktop launches, each allowed a cold start.
  test.setTimeout(600_000)
  const parent = mkdtempSync(path.join(os.tmpdir(), 'orca-e2e-replaced-'))
  const userDataDir = mkdtempSync(path.join(parent, 'serve-'))
  const { env } = isolatedServeProfile(userDataDir, {
    NODE_ENV: 'development',
    ORCA_E2E_ENFORCE_SINGLE_INSTANCE_LOCK: '1',
    ORCA_E2E_HEADLESS: '1'
  })
  const port = await freeLoopbackPort()
  let serve = await startServe(env, port)
  const offer = { pairingUrl: serve.pairingUrl }
  const host = new RuntimeClient(userDataDir, 10_000)
  let client = await launchPairedElectronClient(offer, testInfo, 'replaced-terminal')
  try {
    const added = await host.call<{ repo: { id: string } }>('repo.add', {
      path: testRepoPath,
      kind: 'folder'
    })
    let worktreeId = ''
    await expect
      .poll(async () => {
        const listed = await host.call<{ worktrees: { id: string }[] }>('worktree.list', {
          repo: `id:${added.result.repo.id}`
        })
        worktreeId = listed.result.worktrees[0]?.id ?? ''
        return worktreeId
      })
      .not.toBe('')
    await showServerTerminal(client.page, client.environmentId, worktreeId)
    await expect.poll(() => paneHandle(client.page), { timeout: 60_000 }).not.toBeNull()
    const savedHandle = await paneHandle(client.page)
    await typeCommand(client.page, "echo BEFORE''_REBOOT")
    await expect
      .poll(() => getTerminalContent(client.page), { timeout: 30_000 })
      .toContain('BEFORE_REBOOT')

    // The server machine reboots while the desktop is closed: its terminal daemon goes too.
    await client.quitPreservingProfile()
    await serve.stop()
    await cleanupE2EDaemons(userDataDir)
    // The desktop reopens first, so the pane attaches with its saved terminal and waits.
    client = await launchPairedElectronClient(offer, testInfo, 'replaced-terminal', {
      reuseUserDataDir: client.userDataDir,
      hostMayBeDown: true
    })
    await showServerTerminal(client.page, client.environmentId, worktreeId)
    await expect.poll(() => paneHandle(client.page), { timeout: 60_000 }).toBe(savedHandle)
    serve = await startServe(env, port)
    await expect
      .poll(
        async () => {
          const handle = await paneHandle(client.page)
          return handle !== null && handle !== savedHandle
        },
        { timeout: 60_000, message: 'the reopened pane never bound the server’s new terminal' }
      )
      .toBe(true)

    await typeCommand(client.page, "echo AFTER''_REBOOT")
    await expect
      .poll(() => getTerminalContent(client.page), {
        timeout: 30_000,
        message: 'typing after the rebind was held instead of reaching the new shell'
      })
      .toContain('AFTER_REBOOT')
  } finally {
    await client.dispose()
    await serve.stop()
    await cleanupE2EDaemons(userDataDir)
    rmSync(parent, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
  }
})
