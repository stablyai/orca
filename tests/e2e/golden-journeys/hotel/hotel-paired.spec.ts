// Hotel across a pairing, on ONE machine: the test app is the host; a second isolated Electron
// profile pairs to it over loopback. Agents and mail run on the host; the Hotel is opened on the
// client. Same-machine pairing only — not evidence for physically separate computers.
import path from 'node:path'
import { expect, type Page } from '@stablyai/playwright-test'
import { test } from '../../desktop/electron-fixtures/orca-app'
import { startHiddenRendererFrameCapture } from '../../desktop/electron-fixtures/hidden-renderer-frame-capture'
import {
  ensureTerminalVisible,
  waitForActiveWorktree,
  waitForSessionReady
} from '../../desktop/renderer-probes/store'
import { createTerminalTabFromMenu } from '../../terminal/layout/terminal-tab-menu'
import {
  createRuntimeDesktopPairingOffer,
  launchPairedElectronClient
} from '../../remote/paired-runtime/client-hosts/paired-electron-client'
import {
  chip,
  declineThemeOffer,
  HOTEL_CLIENT_PROFILE_SETTINGS,
  evidenceDir,
  HOTEL,
  mail,
  openHotelFromMenu,
  quietIsolatedProfile,
  selectBySearch,
  sizeHiddenWindow,
  startAgent,
  tell
} from './hotel-native-drivers'

async function showHostWorkspace(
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

test.describe('Hotel across a pairing', () => {
  test('a paired client sees the host’s agents and live mail, named by computer', async ({
    electronApp,
    orcaPage
  }, testInfo) => {
    // Launches and pairs a second Electron profile, then awaits host agents and mail up to 60 s each.
    test.setTimeout(300_000)
    const out = evidenceDir(testInfo)
    await waitForSessionReady(orcaPage)
    const worktreeId = await waitForActiveWorktree(orcaPage)
    await ensureTerminalVisible(orcaPage)
    await sizeHiddenWindow(electronApp)
    await quietIsolatedProfile(orcaPage)
    const parser = await startAgent(
      orcaPage,
      path.join(testInfo.outputDir, 'host-parser.log'),
      'claude-code'
    )
    await tell(orcaPage, parser, 'working Refactor the parser', 'HOTEL_PROGRAM_REPORTED working')
    await createTerminalTabFromMenu(orcaPage)
    const tests = await startAgent(
      orcaPage,
      path.join(testInfo.outputDir, 'host-tests.log'),
      'codex'
    )
    await tell(orcaPage, tests, 'blocked question', 'HOTEL_PROGRAM_REPORTED blocked')

    const offer = await createRuntimeDesktopPairingOffer(orcaPage)
    const client = await launchPairedElectronClient(offer, testInfo, 'Hotel Host', {
      profileSettings: HOTEL_CLIENT_PROFILE_SETTINGS
    })
    try {
      await sizeHiddenWindow(client.app)
      await quietIsolatedProfile(client.page)
      await showHostWorkspace(client.page, client.environmentId, worktreeId)
      const stopCapture = await startHiddenRendererFrameCapture(client.page)
      try {
        await openHotelFromMenu(client.page)
        await expect(chip(client.page, 'Working').locator('b')).toHaveText('1', { timeout: 60_000 })
        await expect(chip(client.page, 'Needs you').locator('b')).toHaveText('1', {
          timeout: 60_000
        })
        await selectBySearch(client.page, 'claude')
        const card = client.page.locator(`${HOTEL} [data-hotel-card]`)
        await expect(card).toContainText('Hotel Host')
        await expect(card).not.toContainText('This computer')

        // Mail stored on the host reaches the client's Hotel through the host's own stream.
        await mail(
          orcaPage,
          parser,
          tests,
          'Host mail to the tester',
          'Seen from the paired client.'
        )
        await expect(card.locator('[data-hotel-mail-route]')).toHaveText(/claude → codex/, {
          timeout: 30_000
        })
        await expect(card).toContainText('Seen from the paired client.')
        await declineThemeOffer(client.page)
        await client.page.screenshot({ path: path.join(out, 'paired-01-client-sees-host.png') })
      } finally {
        await stopCapture()
      }
    } finally {
      await client.dispose()
    }
  })
})
