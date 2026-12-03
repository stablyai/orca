// Hotel watching a paired host that goes away and comes back, on ONE machine: an independently
// owned, isolated `orca serve` host (fixed port, same profile across restarts) and a second isolated
// Electron profile paired to it. The host first stops before anyone was seen there; then, back up,
// it runs two scripted agents in two workspaces (one never selected on the client) and stops again;
// then it comes back with fresh state. Same-machine pairing is protocol evidence only, not evidence
// for physically separate computers.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect } from '@stablyai/playwright-test'
import { test } from '../../desktop/electron-fixtures/orca-app'
import { cleanupE2EDaemons } from '../../desktop/electron-fixtures/electron-process-shutdown'
import { startHiddenRendererFrameCapture } from '../../desktop/electron-fixtures/hidden-renderer-frame-capture'
import { RuntimeClient } from '../../../../src/cli/runtime/client'
import { isolatedServeProfile } from '../../remote/paired-runtime/client-hosts/orca-serve-cli-host'
import { launchPairedElectronClient } from '../../remote/paired-runtime/client-hosts/paired-electron-client'
import {
  chip,
  declineThemeOffer,
  HOTEL_CLIENT_PROFILE_SETTINGS,
  evidenceDir,
  HOTEL,
  openHotelFromMenu,
  quietIsolatedProfile,
  residentCount,
  sizeHiddenWindow,
  startHostAgent,
  tellHost
} from './hotel-native-drivers'
import { freeLoopbackPort, startHotelServeHost } from './hotel-serve-host'
import {
  clientAgentRowEvidence,
  hostAgentPane,
  hostTerminalForPane,
  isProcessAlive,
  hostLiveTruth,
  hotelResidentsOn
} from './hotel-host-truth'

test('a paired host: never seen, retained as unknown while down, fresh when it returns', async ({
  testRepoPath
}, testInfo) => {
  // Three `orca serve` host starts and two stops, each awaited up to 120 s on the paired client.
  test.setTimeout(420_000)
  const out = evidenceDir(testInfo)
  const parent = mkdtempSync(path.join(os.tmpdir(), 'orca-e2e-hotel-host-'))
  const userDataDir = mkdtempSync(path.join(parent, 'serve-'))
  const secondProject = path.join(parent, 'second-project')
  mkdirSync(secondProject)
  const { env } = isolatedServeProfile(userDataDir, {
    NODE_ENV: 'development',
    ORCA_E2E_ENFORCE_SINGLE_INSTANCE_LOCK: '1',
    ORCA_E2E_HEADLESS: '1'
  })
  const port = await freeLoopbackPort()
  let serve = await startHotelServeHost(env, port)
  let host = new RuntimeClient(userDataDir, 15_000)
  // Cleanup covers the host from here, even if the client never launches.
  let launched: { dispose: () => Promise<void> } | undefined
  try {
    const client = await launchPairedElectronClient(
      { pairingUrl: serve.pairingUrl },
      testInfo,
      'Hotel Host',
      { profileSettings: HOTEL_CLIENT_PROFILE_SETTINGS }
    )
    launched = client
    const worktreeOf = async (folder: string): Promise<string> => {
      const added = await host.call<{ repo: { id: string } }>('repo.add', {
        path: folder,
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
      return worktreeId
    }
    const first = await worktreeOf(testRepoPath)
    const second = await worktreeOf(secondProject)
    const page = client.page
    await sizeHiddenWindow(client.app)
    await quietIsolatedProfile(page)
    // The client selects the first host workspace only; the second is never selected.
    await expect
      .poll(
        () =>
          page.evaluate(
            (id) =>
              window.__store
                ?.getState()
                .allWorktrees()
                .some((w) => w.id === id) ?? false,
            first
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
      { worktreeId: first, environmentId: client.environmentId }
    )
    const stopCapture = await startHiddenRendererFrameCapture(page)
    try {
      await openHotelFromMenu(page)
      const hotel = page.locator(HOTEL)
      const sources = hotel.locator('[data-hotel-sources]')
      expect(await residentCount(page)).toBe(0)

      // Stopped before anyone was seen there: the Hotel says so, and claims nobody.
      await serve.stop()
      await cleanupE2EDaemons(userDataDir)
      await expect(sources).toContainText(
        'Hotel Host is not answering. Nobody has been seen there yet.',
        { timeout: 90_000 }
      )
      expect(await residentCount(page)).toBe(0)
      await declineThemeOffer(page)
      await page.screenshot({ path: path.join(out, 'paired-01-never-seen-host-down.png') })

      // Back on the same port and profile: the client reconnects and the notice goes.
      serve = await startHotelServeHost(env, port)
      host = new RuntimeClient(userDataDir, 15_000)
      await expect(hotel).not.toContainText('Hotel Host is not answering', { timeout: 120_000 })
      const parser = await startHostAgent(
        host,
        first,
        path.join(testInfo.outputDir, 'host-parser.log'),
        'claude-code'
      )
      const docs = await startHostAgent(
        host,
        second,
        path.join(testInfo.outputDir, 'host-docs.log'),
        'codex'
      )
      await tellHost(host, parser, 'working Refactor the parser', 'HOTEL_PROGRAM_REPORTED working')
      await tellHost(host, docs, 'blocked question', 'HOTEL_PROGRAM_REPORTED blocked')

      // Each agent's pane by the host's own record, and the Hotel's residents compared with what
      // the host independently reports (its live terminals and the agents' own processes).
      const panes = [await hostAgentPane(host, parser), await hostAgentPane(host, docs)]
      const environmentId = client.environmentId
      const upTruth = await hostLiveTruth(host, environmentId, panes)
      expect(upTruth.expected).toHaveLength(2)
      await expect
        .poll(() => hotelResidentsOn(page, 'Hotel Host'), { timeout: 60_000 })
        .toEqual(upTruth.expected)
      await expect(chip(page, 'Working').locator('b')).toHaveText('1')
      await expect(chip(page, 'Needs you').locator('b')).toHaveText('1')
      // The agent in the unselected workspace is a resident, on the host's computer.
      const search = page.getByRole('searchbox', { name: 'Find a resident' })
      await search.fill('second-project')
      await expect(hotel.locator('[data-hotel-match-count]')).toHaveText('Matches: 1')
      await search.press('Enter')
      const card = hotel.locator('[data-hotel-card]')
      await expect(card).toContainText('Hotel Host')
      await expect(card).toContainText('Needs you')
      await card.getByRole('button', { name: 'Close details' }).click()
      await search.fill('')
      await declineThemeOffer(page)
      await page.screenshot({ path: path.join(out, 'paired-02-host-up.png') })

      // The host goes away: its residents stay, as unknown, and the Hotel says what it cannot see.
      // A real host restart: the app stops, its terminal daemon (and the PTYs it holds) stays.
      await serve.stop()
      await expect(sources).toContainText(
        'Hotel Host is not answering. Showing 2 last seen there, state unknown.',
        { timeout: 90_000 }
      )
      await expect(sources).toContainText('Mail on Hotel Host cannot be observed right now.')
      await expect(chip(page, 'Unknown').locator('b')).toHaveText('2')
      await expect(chip(page, 'Working').locator('b')).toHaveText('0')
      // The retained sightings are the same two panes, now unknown: exactly what the comparison
      // below must not accept once the host answers again.
      const retained = await hotelResidentsOn(page, 'Hotel Host')
      expect(retained).toEqual(upTruth.expected.map((entry) => entry.replace(/=\S+$/, '=unknown')))
      await search.fill('second-project')
      await search.press('Enter')
      await expect(card).toContainText('Its computer is not answering')
      await expect(card.getByRole('button', { name: 'Open conversation' })).toBeDisabled()
      await declineThemeOffer(page)
      await page.screenshot({ path: path.join(out, 'paired-03-host-down.png') })
      await card.getByRole('button', { name: 'Close details' }).click()
      await search.fill('')

      // While the host is away, one agent crashes (its process is killed; its kept-open shell may
      // live on) and the other keeps running.
      process.kill(docs.pid, 'SIGKILL')
      await expect.poll(() => isProcessAlive(docs.pid)).toBe(false)
      expect(isProcessAlive(parser.pid)).toBe(true)

      // The host returns. The truth is the restarted host's own inventory and the agents' own
      // processes, never the Hotel's count: the Hotel must show exactly the live agents' panes in
      // their own last-reported states, with no retained or stale sighting and no live agent
      // missing. First before anyone reports again, so neither the crashed agent's last claim nor
      // the survivor's can be refreshed by new evidence; then after the survivor reports a change.
      serve = await startHotelServeHost(env, port)
      host = new RuntimeClient(userDataDir, 15_000)
      await expect(hotel).not.toContainText('Hotel Host is not answering', { timeout: 120_000 })
      const survivor = `runtime:${environmentId}|${panes[0]!.tabId}:${panes[0]!.leafId}`
      const expectHotelMatchesHost = async (phase: string): Promise<string[]> => {
        let truth = await hostLiveTruth(host, environmentId, panes)
        const matched = expect
          .poll(
            async () => {
              truth = await hostLiveTruth(host, environmentId, panes)
              const shown = await hotelResidentsOn(page, 'Hotel Host')
              return JSON.stringify(shown) === JSON.stringify(truth.expected)
                ? 'match'
                : JSON.stringify({ shown, expected: truth.expected })
            },
            { timeout: 60_000 }
          )
          .toBe('match')
        await matched.catch(async (error: unknown) => {
          writeFileSync(
            path.join(out, `host-${phase}-mismatch-client-rows.json`),
            await clientAgentRowEvidence(page)
          )
          const hostStatuses = await Promise.all(
            panes.map(async (pane) => {
              const terminal = await hostTerminalForPane(host, pane).catch(() => null)
              return terminal
                ? host.call<unknown>('terminal.agentStatus', { terminal }).then((r) => r.result)
                : 'pane not listed'
            })
          )
          writeFileSync(
            path.join(out, `host-${phase}-mismatch-host.txt`),
            `${truth.detail}\nhost agent status per pane: ${JSON.stringify(hostStatuses, null, 2)}\n`
          )
          throw error
        })
        writeFileSync(path.join(out, `host-${phase}.txt`), `${truth.detail}\n`)
        console.log(`[hotel] host ${phase}: ${truth.detail}`)
        return truth.expected
      }
      // The survivor is a resident and the crashed agent is not. The restarted host lists the
      // survivor's pane with its process alive, but vouches for no state until it reports again, so
      // it is shown as present and unconfirmed: neither its old claim nor the crashed one's is kept.
      expect(await expectHotelMatchesHost('after-restart')).toEqual([`${survivor}=unknown`])
      await expect(chip(page, 'Unknown').locator('b')).toHaveText('1')
      await expect(chip(page, 'Needs you').locator('b')).toHaveText('0')
      // The survivor reports a change through the pane its host now lists: current evidence again.
      await tellHost(
        host,
        { ...parser, terminal: await hostTerminalForPane(host, panes[0]!) },
        'blocked question about the parser',
        'HOTEL_PROGRAM_REPORTED blocked'
      )
      expect(await expectHotelMatchesHost('after-survivor-report')).toEqual([
        `${survivor}=needs-you`
      ])
      await expect(chip(page, 'Unknown').locator('b')).toHaveText('0')
      // A new agent there is current, not a replay, and joins exactly the host's live set.
      const resumed = await startHostAgent(
        host,
        first,
        path.join(testInfo.outputDir, 'host-resumed.log'),
        'claude-code'
      )
      await tellHost(host, resumed, 'working Pick up the parser', 'HOTEL_PROGRAM_REPORTED working')
      const withResumed = [...panes, await hostAgentPane(host, resumed)]
      const finalTruth = await hostLiveTruth(host, environmentId, withResumed)
      expect(finalTruth.expected).toContain(
        `runtime:${environmentId}|${withResumed[2]!.tabId}:${withResumed[2]!.leafId}=working`
      )
      await expect
        .poll(() => hotelResidentsOn(page, 'Hotel Host'), { timeout: 60_000 })
        .toEqual(finalTruth.expected)
      await expect(chip(page, 'Unknown').locator('b')).toHaveText('0')
      await hotel.getByRole('button', { name: 'Fit everyone' }).click()
      await declineThemeOffer(page)
      await page.screenshot({ path: path.join(out, 'paired-04-host-resumed.png') })
    } finally {
      await stopCapture()
    }
  } finally {
    await launched?.dispose()
    await serve.stop()
    await cleanupE2EDaemons(userDataDir)
    rmSync(parent, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
  }
})
