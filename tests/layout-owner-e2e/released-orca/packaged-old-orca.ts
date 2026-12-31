// Use the pinned packaged build named by ORCA_CROSS_VERSION_PACKAGED_EXECUTABLE; skip locally when unavailable, fail in CI.
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  _electron as electron,
  type ElectronApplication,
  type Page,
  type TestInfo
} from '@stablyai/playwright-test'
import { runProcess } from '@orca/process-host'
import { forwardElectronProcessLogs } from '../electron-app/orca-app'
import { getE2ECompletedOnboardingProfile } from '../../e2e/desktop/electron-fixtures/e2e-completed-onboarding-profile'
import { getElectronIsolatedKeychainArgs } from '../../e2e/desktop/electron-fixtures/electron-launch-args'
import {
  cleanupE2EDaemons,
  closeElectronAppForE2E
} from '../electron-app/electron-process-shutdown'
import {
  assertElectronResolvedIsolatedHome,
  createElectronHomeIsolation
} from '../../e2e/desktop/electron-fixtures/electron-home-isolation'
import type { RuntimeDesktopPairingOffer } from '../paired-clients/paired-electron-client'
import type { OrcaCliResult } from '../server-hosts/compiled-orca-cli'
import {
  cleanPackagedInheritedEnv,
  collectCleanupFailures,
  removePackagedProfile
} from './packaged-old-orca-serve'

export {
  cleanPackagedInheritedEnv,
  collectCleanupFailures,
  launchPackagedServeHost,
  type PackagedServeHost
} from './packaged-old-orca-serve'

export const PACKAGED_EXECUTABLE_ENV = 'ORCA_CROSS_VERSION_PACKAGED_EXECUTABLE'

export const packagedExecutable = process.env[PACKAGED_EXECUTABLE_ENV]

export const packagedExecutableMissing = !packagedExecutable || !existsSync(packagedExecutable)

// CI must fail rather than silently skip old-release coverage when the pinned release is absent.
if (process.env.CI && packagedExecutableMissing) {
  throw new Error(
    `${PACKAGED_EXECUTABLE_ENV} must point at an existing released Orca executable in CI (got ${JSON.stringify(packagedExecutable ?? '')})`
  )
}

export type PackagedPairedClient = {
  app: ElectronApplication
  environmentId: string
  page: Page
  status: { capabilities: string[] }
  version: string
  dispose(): Promise<void>
}

/** Opens an existing profile directory in the packaged release desktop (hidden). */
export async function launchPackagedDesktopOnProfile(
  executablePath: string,
  userDataDir: string,
  testInfo: TestInfo
): Promise<{ app: ElectronApplication; page: Page }> {
  const homeIsolation = createElectronHomeIsolation({
    inheritedEnv: cleanPackagedInheritedEnv(),
    launchEnv: {},
    extraEnv: {},
    userDataDir
  })
  const app = await electron.launch({
    executablePath,
    args: getElectronIsolatedKeychainArgs(),
    env: {
      ...homeIsolation.env,
      NODE_ENV: 'production',
      ORCA_BYPASS_SINGLE_INSTANCE_LOCK: '1',
      ORCA_E2E_HEADLESS: '1'
    }
  })
  forwardElectronProcessLogs(app, testInfo)
  try {
    assertElectronResolvedIsolatedHome(
      await app.evaluate(({ app: electronApp }) => electronApp.getPath('home')),
      homeIsolation
    )
    const page = await app.firstWindow({ timeout: 120_000 })
    await page.waitForLoadState('domcontentloaded')
    return { app, page }
  } catch (error) {
    await closeElectronAppForE2E(app)
    throw error
  }
}

/** The packaged desktop, hidden, paired to `offer` through its own Settings call. */
export async function launchPackagedPairedClient(args: {
  executablePath: string
  offer: RuntimeDesktopPairingOffer
  testInfo: TestInfo
  name?: string
}): Promise<PackagedPairedClient> {
  const userDataDir = mkdtempSync(path.join(os.tmpdir(), 'orca-e2e-packaged-client-'))
  let app: ElectronApplication | undefined
  try {
    const profile = getE2ECompletedOnboardingProfile()
    // A released build exposes no terminal handle; the DOM renderer leaves drawn rows as text.
    const settings = { ...profile.settings, terminalGpuAcceleration: 'off' }
    writeFileSync(
      path.join(userDataDir, 'orca-data.json'),
      `${JSON.stringify({ ...profile, settings }, null, 2)}\n`
    )
    const homeIsolation = createElectronHomeIsolation({
      inheritedEnv: cleanPackagedInheritedEnv(),
      launchEnv: {},
      extraEnv: {},
      userDataDir
    })
    app = await electron.launch({
      executablePath: args.executablePath,
      args: [],
      env: {
        ...homeIsolation.env,
        NODE_ENV: 'production',
        ORCA_BYPASS_SINGLE_INSTANCE_LOCK: '1',
        ORCA_E2E_HEADLESS: '1'
      }
    })
    forwardElectronProcessLogs(app, args.testInfo)
    assertElectronResolvedIsolatedHome(
      await app.evaluate(({ app: electronApp }) => electronApp.getPath('home')),
      homeIsolation
    )
    const page = await app.firstWindow({ timeout: 120_000 })
    await page.waitForLoadState('domcontentloaded')
    const [status, version, environmentId] = await Promise.all([
      page.evaluate(() => window.api.runtime.getStatus()),
      app.evaluate(({ app: electronApp }) => electronApp.getVersion()),
      page.evaluate(
        async ({ pairingUrl, name }) => {
          const result = await window.api.runtimeEnvironments.addFromPairingCode({
            name,
            pairingCode: pairingUrl
          })
          const response = await window.api.runtimeEnvironments.getStatus({
            selector: result.environment.id,
            timeoutMs: 30_000
          })
          if (!response.ok) {
            throw new Error(`${response.error.code}: ${response.error.message}`)
          }
          return result.environment.id
        },
        { pairingUrl: args.offer.pairingUrl, name: args.name ?? 'packaged old client' }
      )
    ])
    // A capability check against a missing list would pass vacuously.
    if (!status.capabilities) {
      throw new Error(`packaged Orca ${version} reported no runtime capabilities`)
    }
    const launched = app
    return {
      app: launched,
      environmentId,
      page,
      status: { capabilities: status.capabilities },
      version,
      dispose: async () => {
        const failures = await collectCleanupFailures([
          () => closeElectronAppForE2E(launched),
          () => cleanupE2EDaemons(userDataDir),
          () => removePackagedProfile(userDataDir)
        ])
        if (failures.length > 0) {
          throw new AggregateError(failures, 'Failed to clean up packaged paired client')
        }
      }
    }
  } catch (error) {
    const cleanupErrors = await collectCleanupFailures([
      ...(app ? [() => closeElectronAppForE2E(app!)] : []),
      () => cleanupE2EDaemons(userDataDir),
      () => removePackagedProfile(userDataDir)
    ])
    if (cleanupErrors.length > 0) {
      throw new AggregateError(
        [error, ...cleanupErrors],
        'Packaged client startup and cleanup failed'
      )
    }
    throw error
  }
}

/** The packaged build's bundled CLI entry, run the way its `bin/orca` launcher runs it. */
function packagedCliEntry(executablePath: string): string {
  const resources =
    process.platform === 'darwin'
      ? path.join(path.dirname(executablePath), '..', 'Resources')
      : path.join(path.dirname(executablePath), 'resources')
  return path.join(resources, 'app.asar.unpacked', 'out', 'cli', 'index.js')
}

/** The packaged build's own CLI against the runtime whose profile is `userDataDir`. */
export async function runPackagedOrcaCli(
  executablePath: string,
  userDataDir: string,
  args: string[],
  timeoutMs = 120_000
): Promise<OrcaCliResult> {
  const result = await runProcess({
    program: executablePath,
    args: [packagedCliEntry(executablePath), ...args],
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', ORCA_USER_DATA_PATH: userDataDir },
    timeoutMs,
    maxOutputBytes: 4 * 1024 * 1024
  })
  let json: OrcaCliResult['json'] = null
  try {
    json = JSON.parse(result.stdout)
  } catch {
    json = null
  }
  return { args, code: result.code, stdout: result.stdout, stderr: result.stderr, json }
}
