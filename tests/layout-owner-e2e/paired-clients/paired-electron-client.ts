import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import os from 'node:os'
import path from 'node:path'
import {
  _electron as electron,
  type ElectronApplication,
  type Page,
  type TestInfo
} from '@stablyai/playwright-test'

import type { ContextualTourId } from '../../../src/shared/feature-education/contextual-tours/contextual-tours'
import { getE2ECompletedOnboardingProfile } from '../../e2e/desktop/electron-fixtures/e2e-completed-onboarding-profile'
import { getOrcaElectronLaunchArgs } from '../../e2e/desktop/electron-fixtures/electron-launch-args'
import { installMainStartedPaneSpawnOracle } from '../electron-app/main-started-pane-spawn-oracle'
import {
  runWithOracleCleanCheck,
  watchPageForLayoutCacheOracle
} from '../layout-checks/layout-cache-oracle-e2e'
import {
  cleanupE2EDaemons,
  closeElectronAppForE2E
} from '../electron-app/electron-process-shutdown'
import {
  assertElectronResolvedIsolatedHome,
  createElectronHomeIsolation
} from '../../e2e/desktop/electron-fixtures/electron-home-isolation'
import { retryTransientMainEvaluate } from '../../e2e/desktop/electron-fixtures/electron-main-evaluate-retry'
import { forwardElectronProcessLogs } from '../electron-app/orca-app'
import {
  replaceRuntimePairingInPlace,
  type SameIdPairingReplacement
} from '../../e2e/remote/paired-runtime/client-hosts/nested-runtime-same-id-pairing'
import {
  createPairedWebClientUrl,
  type PairedWebClientOptions
} from '../../e2e/remote/paired-runtime/client-hosts/paired-web-client-url'
import { selectPairedRuntimeEnvironment } from './paired-client-runtime-environment'

export { rePairPairedElectronClient } from './paired-client-runtime-environment'

export type { SameIdPairingReplacement } from '../../e2e/remote/paired-runtime/client-hosts/nested-runtime-same-id-pairing'

export type PairedElectronClient = {
  app: ElectronApplication
  page: Page
  environmentId: string
  captureDirectSshAttempts: () => Promise<void>
  /** Closes the app AND deletes the profile. For a restart, use `quitPreservingProfile`. */
  dispose: () => Promise<void>
  // Keep the profile and bounded shutdown path for restart; dispose deletes persistence and bare app.close can hang.
  quitPreservingProfile: () => Promise<void>
  getDirectSshAttemptTargetIds: () => Promise<string[]>
  installDirectSshAttemptProbe: () => Promise<void>
  replacePairingInPlace: (offer: RuntimeDesktopPairingOffer) => Promise<SameIdPairingReplacement>
  /** Profile directory backing this client. Pass it to `reuseUserDataDir` to relaunch the same device. */
  userDataDir: string
}

export type RuntimeDesktopPairingOffer = {
  pairingUrl: string
  webClientUrl?: string
}

export type PairedWebClient = {
  page: Page
  dispose: () => Promise<void>
}

const DIRECT_SSH_PROBE_CANARY_TARGET_ID = '__orca_e2e_direct_ssh_probe_canary__'

function readDirectSshAttemptTargetIds(probePath: string): string[] {
  try {
    return (
      readFileSync(probePath, 'utf8')
        .split(/\r?\n/)
        .filter(Boolean)
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: restored layout-owner e2e; the value is read from the app under test and the assertion that follows checks its shape.
        .map((line) => JSON.parse(line) as string)
    )
  } catch {
    return []
  }
}

async function removeProfile(userDataDir: string): Promise<void> {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      rmSync(userDataDir, { recursive: true, force: true })
      return
    } catch (error) {
      if (attempt === 4) {
        throw error
      }
      await new Promise((resolve) => setTimeout(resolve, 250 * (attempt + 1)))
    }
  }
}

export async function createRuntimeDesktopPairingOffer(
  hubPage: Page
): Promise<RuntimeDesktopPairingOffer> {
  return hubPage.evaluate(async () => {
    const offer = await window.api.mobile.getRuntimePairingUrl({
      address: '127.0.0.1',
      rotate: true
    })
    if (!offer.available || !offer.pairingUrl) {
      throw new Error('HUB runtime did not provide a desktop pairing URL')
    }
    return {
      pairingUrl: offer.pairingUrl,
      ...(offer.webClientUrl ? { webClientUrl: offer.webClientUrl } : {})
    }
  })
}

/** The phone QR a desktop shows in Settings, minted LAN-only so no Relay is involved. */
export async function createDesktopMobilePairingOffer(
  desktopPage: Page
): Promise<RuntimeDesktopPairingOffer> {
  return desktopPage.evaluate(async () => {
    const offer = await window.api.mobile.getPairingQR({
      address: '127.0.0.1',
      connectionMode: 'local-only'
    })
    if (!offer.available) {
      throw new Error(`Desktop did not mint a mobile pairing offer: ${JSON.stringify(offer)}`)
    }
    return { pairingUrl: offer.pairingUrl }
  })
}

export async function launchPairedWebClient(
  hubApp: ElectronApplication,
  offer: RuntimeDesktopPairingOffer,
  options: PairedWebClientOptions = {}
): Promise<PairedWebClient> {
  if (!offer.webClientUrl) {
    throw new Error('HUB runtime did not provide a paired web client URL')
  }
  const clientUrl = createPairedWebClientUrl(offer.webClientUrl, options)
  let page: Page | undefined
  const pagePromise = hubApp.waitForEvent('window').then((candidate) => (page = candidate))
  try {
    await hubApp.evaluate(
      async ({ BrowserWindow }, { partition, url }) => {
        const clientWindow = new BrowserWindow({
          height: 1200,
          show: false,
          width: 1440,
          webPreferences: {
            contextIsolation: true,
            nodeIntegration: false,
            partition,
            sandbox: true
          }
        })
        await clientWindow.loadURL(url).catch((error) => {
          clientWindow.destroy()
          throw error
        })
      },
      {
        partition: `e2e-nested-runtime-web-${randomUUID()}`,
        url: clientUrl
      }
    )
    page = await pagePromise
    if (options.waitForWorkspace !== false) {
      await page.locator('[data-worktree-sidebar]').waitFor({ state: 'visible', timeout: 30_000 })
    }
    return { page, dispose: () => page?.close() ?? Promise.resolve() }
  } catch (error) {
    void pagePromise.catch(() => undefined)
    await page?.close().catch(() => undefined)
    throw error
  }
}

export async function launchPairedElectronClient(
  offer: RuntimeDesktopPairingOffer,
  testInfo: TestInfo,
  name: string,
  // Reuse the stored pairing credential/device id across relaunch, matching a real reopen.
  options: {
    allowOffline?: boolean
    extraEnv?: Record<string, string>
    reuseUserDataDir?: string
    // One-time tours that would otherwise overlay the controls a spec drives.
    seenContextualTourIds?: readonly ContextualTourId[]
  } = {}
): Promise<PairedElectronClient> {
  const reusedProfile = options.reuseUserDataDir !== undefined
  const userDataDir =
    options.reuseUserDataDir ?? mkdtempSync(path.join(os.tmpdir(), 'orca-e2e-paired-desktop-'))
  const directSshProbePath = path.join(userDataDir, 'forbidden-local-ssh-connects.jsonl')
  if (!reusedProfile) {
    const completed = getE2ECompletedOnboardingProfile()
    const seenContextualTourIds: readonly ContextualTourId[] = [
      ...completed.ui.contextualToursSeenIds,
      ...(options.seenContextualTourIds ?? [])
    ]
    const profile = {
      ...completed,
      ui: { ...completed.ui, contextualToursSeenIds: seenContextualTourIds }
    }
    writeFileSync(path.join(userDataDir, 'orca-data.json'), `${JSON.stringify(profile, null, 2)}\n`)
  }
  const { ELECTRON_RUN_AS_NODE: _unused, ...cleanEnv } = process.env
  void _unused
  const homeIsolation = createElectronHomeIsolation({
    inheritedEnv: cleanEnv,
    launchEnv: {},
    extraEnv: options.extraEnv ?? {},
    userDataDir
  })
  const mainPath = path.join(process.cwd(), 'out', 'main', 'index.js')
  const recordVideoDir = process.env.ORCA_E2E_RECORD_VIDEO === '1' ? testInfo.outputDir : null
  if (recordVideoDir) {
    mkdirSync(recordVideoDir, { recursive: true })
  }
  const app = await electron.launch({
    args: getOrcaElectronLaunchArgs(mainPath, false),
    ...(recordVideoDir
      ? { recordVideo: { dir: recordVideoDir, size: { width: 1920, height: 1080 } } }
      : {}),
    env: {
      ...homeIsolation.env,
      NODE_ENV: 'development',
      ORCA_E2E_HEADLESS: '1',
      ORCA_E2E_FORBID_LOCAL_SSH_CONNECT_PROBE: directSshProbePath
    }
  })

  // Forward logs before the home assertion so startup failures retain app diagnostics.
  forwardElectronProcessLogs(app, testInfo)
  try {
    assertElectronResolvedIsolatedHome(
      await retryTransientMainEvaluate(() =>
        app.evaluate(({ app: electronApp }) => electronApp.getPath('home'))
      ),
      homeIsolation
    )
    const page = await app.firstWindow({ timeout: 120_000 })
    const oracleWatcher = watchPageForLayoutCacheOracle(page)
    await page.waitForLoadState('domcontentloaded')
    await installMainStartedPaneSpawnOracle(app)
    await page.waitForFunction(() => Boolean(window.__store), null, { timeout: 30_000 })
    await page.waitForFunction(
      () => window.__store?.getState().workspaceSessionReady === true,
      null,
      { timeout: 30_000 }
    )
    const canaryBlocked = await page.evaluate(async (targetId) => {
      try {
        await window.api.ssh.connect({ targetId })
        return false
      } catch (error) {
        return String(error).includes('e2e_forbidden_local_ssh_connect')
      }
    }, DIRECT_SSH_PROBE_CANARY_TARGET_ID)
    if (
      !canaryBlocked ||
      !readDirectSshAttemptTargetIds(directSshProbePath).includes(DIRECT_SSH_PROBE_CANARY_TARGET_ID)
    ) {
      throw new Error('Paired-client direct SSH probe did not intercept its canary attempt')
    }

    const environmentId = await selectPairedRuntimeEnvironment(page, {
      name,
      pairingUrl: offer.pairingUrl,
      reusedProfile,
      allowOffline: options.allowOffline
    })
    const captureDirectSshAttempts = async (): Promise<void> => {}
    const replacePairingInPlace = async (
      replacementOffer: RuntimeDesktopPairingOffer
    ): Promise<SameIdPairingReplacement> =>
      replaceRuntimePairingInPlace({
        environmentId: client.environmentId,
        page,
        pairingUrl: replacementOffer.pairingUrl,
        userDataDir
      })

    const client: PairedElectronClient = {
      app,
      page,
      environmentId,
      captureDirectSshAttempts,
      dispose: async () =>
        runWithOracleCleanCheck(oracleWatcher, async () => {
          await closeElectronAppForE2E(app)
          await cleanupE2EDaemons(userDataDir)
          await removeProfile(userDataDir)
        }),
      quitPreservingProfile: async () =>
        runWithOracleCleanCheck(oracleWatcher, async () => {
          await closeElectronAppForE2E(app)
          await cleanupE2EDaemons(userDataDir)
        }),
      getDirectSshAttemptTargetIds: async () => {
        return readDirectSshAttemptTargetIds(directSshProbePath).filter(
          (targetId) => targetId !== DIRECT_SSH_PROBE_CANARY_TARGET_ID
        )
      },
      installDirectSshAttemptProbe: async () => {},
      replacePairingInPlace,
      userDataDir
    }
    return client
  } catch (error) {
    await closeElectronAppForE2E(app)
    await cleanupE2EDaemons(userDataDir)
    await removeProfile(userDataDir)
    throw error
  }
}
