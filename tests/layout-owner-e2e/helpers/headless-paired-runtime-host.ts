import { cpSync, existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import type { RmOptions } from 'node:fs'
import { createServer } from 'node:net'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { _electron as electron, type ElectronApplication } from '@stablyai/playwright-test'
import { RuntimeClient } from '../../../src/cli/runtime/client'
import { getE2ECompletedOnboardingProfile } from './e2e-completed-onboarding-profile'
import { getOrcaElectronLaunchArgs } from './electron-launch-args'
import { expectServerTookLayoutOwner } from './layout-owner-build'
import {
  cleanupE2EDaemons,
  closeElectronAppForE2E,
  stopServeElectronAppForE2E
} from './electron-process-shutdown'
import {
  assertElectronResolvedIsolatedHome,
  createElectronHomeIsolation
} from './electron-home-isolation'
import type { RuntimeDesktopPairingOffer } from './paired-electron-client'
import { readPairingOffer, readServeReadiness } from './headless-paired-runtime-serve-readiness'
import { retryTransientMainEvaluate } from './electron-main-evaluate-retry'

export type HeadlessPairedRuntimeHost = {
  /** Current serve process. Replaced by `restartServeProcess`, so always read it fresh. */
  readonly app: ElectronApplication
  client: RuntimeClient
  dispose: () => Promise<void>
  offer: RuntimeDesktopPairingOffer
  // Reuse profile, pairing keys and port on serve restart; requires pinnedServePort to preserve existing client identity.
  restartServeProcess: (options?: {
    // Edit only between processes: the old host flushes on quit and the replacement reads on startup.
    betweenProcesses?: () => void | Promise<void>
  }) => Promise<void>
  userDataDir: string
  /** The isolated launch environment, for another host started on the same profile. */
  env: NodeJS.ProcessEnv
  /** Electron's own argv for this serve host, without the serve flags. */
  electronArgs: string[]
}

type HeadlessHostCleanup = () => Promise<void> | void

// Why: Windows keeps a just-killed daemon's handles on the profile briefly, so removal sees EPERM.
const PROFILE_REMOVAL: RmOptions = { recursive: true, force: true, maxRetries: 50, retryDelay: 100 }

/** CI diagnostics: the profile's logs outlive its deletion when this names a directory. */
function preserveProfileLogs(userDataDir: string): void {
  const target = process.env.ORCA_E2E_PRESERVE_PROFILE_LOGS_DIR
  const logs = path.join(userDataDir, 'logs')
  if (target && existsSync(logs)) {
    cpSync(logs, path.join(target, path.basename(userDataDir)), { recursive: true })
  }
}

async function cleanupHeadlessHostResources(cleanups: HeadlessHostCleanup[]): Promise<void> {
  const failures: unknown[] = []
  for (const cleanup of cleanups) {
    try {
      await cleanup()
    } catch (error) {
      failures.push(error)
    }
  }
  if (failures.length > 0) {
    throw new AggregateError(failures, 'Failed to clean up headless paired runtime host')
  }
}

function diagCopyCrashDumps(userDataDir: string): void {
  const log = process.env.ORCA_LAYOUT_SAVE_DIVERGENCE_LOG
  if (!log) {
    return
  }
  const target = path.join(path.dirname(log), 'crash-dumps', path.basename(userDataDir))
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        walk(full)
      } else if (entry.name.endsWith('.dmp')) {
        cpSync(full, path.join(target, entry.name))
        console.log(`[serve host] crash dump copied: ${full}`)
      }
    }
  }
  walk(userDataDir)
}

// Stderr and exit only: stdout carries the pairing offer. A serve host that dies mid-spec is otherwise silent.
function forwardServeProcessLogs(app: ElectronApplication): void {
  if (process.env.ORCA_E2E_FORWARD_APP_LOGS !== '1') {
    return
  }
  const child = app.process()
  child.stderr?.on('data', (chunk: Buffer) => {
    console.error(`[serve host] stderr: ${chunk.toString().trimEnd()}`)
  })
  child.on('exit', (code, signal) => {
    console.log(`[serve host] exit: code=${code ?? 'null'} signal=${signal ?? 'null'}`)
  })
}

// Reserve a stable port for relaunch; --serve-port 0 would strand clients on the previous endpoint.
async function reserveFreeLoopbackPort(): Promise<number> {
  const probe = createServer()
  try {
    await new Promise<void>((resolve, reject) => {
      probe.once('error', reject)
      probe.listen(0, '127.0.0.1', () => {
        probe.off('error', reject)
        resolve()
      })
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: restored layout-owner e2e; the value is read from the app under test and the assertion that follows checks its shape.
    return (probe.address() as AddressInfo).port
  } finally {
    await new Promise<void>((resolve) => probe.close(() => resolve()))
  }
}

export async function launchHeadlessPairedRuntimeHost(
  options: {
    agentBrowserSocketParent?: string
    executablePath?: string
    /** Host-only env seams (e.g. a forced-unavailable snapshot) the paired client must not inherit. */
    extraEnv?: Record<string, string>
    // Mobile scope creates the host’s only offer; desktop plus direct-phone pairing is unsupported.
    pairingScope?: 'runtime' | 'mobile'
    /** Bind a stable loopback port so `restartServeProcess` can reclaim it. */
    pinnedServePort?: boolean
    userDataParent?: string
    /** No browser of its own, as the WSL distro's server: its browser tabs live only on clients. */
    withoutBrowser?: boolean
  } = {}
): Promise<HeadlessPairedRuntimeHost> {
  const userDataDir = mkdtempSync(
    path.join(options.userDataParent ?? os.tmpdir(), 'orca-e2e-headless-paired-')
  )
  const servePort = options.pinnedServePort === true ? await reserveFreeLoopbackPort() : 0
  let agentBrowserSocketDir: string | null = null
  let app: ElectronApplication | undefined
  try {
    agentBrowserSocketDir = options.agentBrowserSocketParent
      ? mkdtempSync(path.join(options.agentBrowserSocketParent, 'orca-ab-'))
      : null
    writeFileSync(
      path.join(userDataDir, 'orca-data.json'),
      `${JSON.stringify(getE2ECompletedOnboardingProfile(), null, 2)}\n`
    )
    const { ELECTRON_RUN_AS_NODE: _unused, ...cleanEnv } = process.env
    void _unused
    const isolation = createElectronHomeIsolation({
      inheritedEnv: cleanEnv,
      launchEnv: {
        NODE_ENV: 'development',
        ORCA_E2E_ENFORCE_SINGLE_INSTANCE_LOCK: '1',
        ORCA_E2E_HEADLESS: '1',
        ...(options.withoutBrowser ? { ORCA_E2E_HEADLESS_SERVE_WITHOUT_BROWSER: '1' } : {})
      },
      extraEnv: options.extraEnv ?? {},
      userDataDir
    })
    if (agentBrowserSocketDir) {
      isolation.env.AGENT_BROWSER_SOCKET_DIR = agentBrowserSocketDir
    }
    const mainPath = path.join(process.cwd(), 'out', 'main', 'index.js')
    const launchServeProcess = (): Promise<ElectronApplication> =>
      electron
        .launch({
          ...(options.executablePath ? { executablePath: options.executablePath } : {}),
          args: [
            ...(options.executablePath ? [] : getOrcaElectronLaunchArgs(mainPath, false)),
            '--serve',
            '--serve-json',
            '--serve-port',
            String(servePort),
            '--serve-pairing-address',
            '127.0.0.1',
            ...(options.pairingScope === 'mobile' ? ['--serve-mobile-pairing'] : [])
          ],
          env: isolation.env
        })
        .then((launched) => {
          forwardServeProcessLogs(launched)
          return launched
        })
    const launchedApp = await launchServeProcess()
    app = launchedApp
    const [offer] = await Promise.all([
      readPairingOffer(launchedApp),
      retryTransientMainEvaluate(() =>
        launchedApp.evaluate(({ app: electronApp }) => electronApp.getPath('home'))
      ).then((home) => assertElectronResolvedIsolatedHome(home, isolation)),
      // Only an executable this checkout built reads the server setting.
      options.executablePath ? undefined : expectServerTookLayoutOwner(launchedApp, isolation.env)
    ])
    let serveProcess = launchedApp
    // Do not re-close an app after failed relaunch or disposal can replace the launch error.
    let serveProcessOpen = true
    return {
      get app() {
        return serveProcess
      },
      client: new RuntimeClient(userDataDir, 5_000),
      offer,
      userDataDir,
      env: isolation.env,
      electronArgs: options.executablePath ? [] : getOrcaElectronLaunchArgs(mainPath, false),
      restartServeProcess: async (restartOptions = {}) => {
        if (options.pinnedServePort !== true) {
          throw new Error(
            'restartServeProcess requires launchHeadlessPairedRuntimeHost({ pinnedServePort: true })'
          )
        }
        await stopServeElectronAppForE2E(serveProcess)
        serveProcessOpen = false
        await restartOptions.betweenProcesses?.()
        const relaunched = await launchServeProcess()
        serveProcess = relaunched
        serveProcessOpen = true
        await readServeReadiness(relaunched, { requirePairingOffer: false })
        if (!options.executablePath) {
          await expectServerTookLayoutOwner(relaunched, isolation.env)
        }
      },
      dispose: async () => {
        const socketDir = agentBrowserSocketDir
        await cleanupHeadlessHostResources([
          ...(serveProcessOpen
            ? [
                () =>
                  closeElectronAppForE2E(serveProcess, {
                    cleanupDaemonsForUserDataDir: userDataDir
                  })
              ]
            : []),
          () => cleanupE2EDaemons(userDataDir),
          () => preserveProfileLogs(userDataDir),
          () => diagCopyCrashDumps(userDataDir),
          () => rmSync(userDataDir, PROFILE_REMOVAL),
          ...(socketDir
            ? [
                () =>
                  rmSync(socketDir, {
                    recursive: true,
                    force: true
                  })
              ]
            : [])
        ])
      }
    }
  } catch (error) {
    const launchedApp = app
    const socketDir = agentBrowserSocketDir
    try {
      await cleanupHeadlessHostResources([
        ...(launchedApp
          ? [
              () =>
                closeElectronAppForE2E(launchedApp, { cleanupDaemonsForUserDataDir: userDataDir })
            ]
          : []),
        () => cleanupE2EDaemons(userDataDir),
        () => preserveProfileLogs(userDataDir),
        () => rmSync(userDataDir, PROFILE_REMOVAL),
        ...(socketDir ? [() => rmSync(socketDir, { recursive: true, force: true })] : [])
      ])
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], 'Headless runtime startup and cleanup failed')
    }
    throw error
  }
}
