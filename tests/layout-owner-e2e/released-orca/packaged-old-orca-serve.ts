import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { RuntimeClient } from '../../../src/cli/runtime/client'
import { resolveElectronExecutable } from '../server-hosts/daemon-generation-runtime-fixture'
import { getE2ECompletedOnboardingProfile } from '../../e2e/desktop/electron-fixtures/e2e-completed-onboarding-profile'
import { createElectronHomeIsolation } from '../../e2e/desktop/electron-fixtures/electron-home-isolation'
import { getOrcaElectronLaunchArgs } from '../../e2e/desktop/electron-fixtures/electron-launch-args'
import { cleanupE2EDaemons } from '../electron-app/electron-process-shutdown'
import {
  isHeadlessPairedRuntimeServeReadyLine,
  parseHeadlessPairedRuntimePairingOffer
} from '../server-hosts/headless-paired-runtime-serve-readiness'
import { spawnUntilReady, type ReadyProcess } from '../server-hosts/orca-serve-cli-host'
import type { RuntimeDesktopPairingOffer } from '../paired-clients/paired-electron-client'

type Cleanup = () => Promise<void> | void

export async function collectCleanupFailures(cleanups: Cleanup[]): Promise<unknown[]> {
  const failures: unknown[] = []
  for (const cleanup of cleanups) {
    try {
      await cleanup()
    } catch (error) {
      failures.push(error)
    }
  }
  return failures
}

export async function removePackagedProfile(userDataDir: string): Promise<void> {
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

/** Strip runner vars so a packaged release runs strictly as shipped. */
export function cleanPackagedInheritedEnv(): NodeJS.ProcessEnv {
  const {
    ELECTRON_RUN_AS_NODE: _node,
    ORCA_LAYOUT_OWNER: _desktopOwner,
    ORCA_SERVER_LAYOUT_OWNER: _serverOwner,
    ORCA_LAYOUT_OWNER_RESOLVED: _resolvedOwner,
    ...cleanEnv
  } = process.env
  void [_node, _desktopOwner, _serverOwner, _resolvedOwner]
  return cleanEnv
}

export type PackagedServeHost = {
  offer: RuntimeDesktopPairingOffer
  client: RuntimeClient
  userDataDir: string
  /** Stops serve (SIGTERM) and starts it again on the same profile and port. */
  restart: (options?: { useCurrentBuild?: boolean }) => Promise<void>
  dispose: () => Promise<void>
}

async function reserveLoopbackPort(): Promise<number> {
  const probe = createServer()
  await new Promise<void>((resolve, reject) => {
    probe.once('error', reject)
    probe.listen(0, '127.0.0.1', () => resolve())
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a TCP listen on a host address reports an AddressInfo.
  const { port } = probe.address() as AddressInfo
  await new Promise<void>((resolve) => probe.close(() => resolve()))
  return port
}

// Spawn directly to capture readiness from process creation; Playwright can consume it before launch resolves.
export async function launchPackagedServeHost(executablePath: string): Promise<PackagedServeHost> {
  // Why /tmp on macOS: the released helper has a 103-byte Unix socket ceiling.
  const parent = process.platform === 'darwin' ? '/tmp' : os.tmpdir()
  const userDataDir = mkdtempSync(path.join(parent, 'orca-e2e-packaged-serve-'))
  writeFileSync(
    path.join(userDataDir, 'orca-data.json'),
    `${JSON.stringify(getE2ECompletedOnboardingProfile(), null, 2)}\n`
  )
  const buildServeEnv = (nodeEnv: 'production' | 'development') =>
    createElectronHomeIsolation({
      inheritedEnv: cleanPackagedInheritedEnv(),
      launchEnv: {
        NODE_ENV: nodeEnv,
        ORCA_E2E_ENFORCE_SINGLE_INSTANCE_LOCK: '1',
        ORCA_E2E_HEADLESS: '1'
      },
      extraEnv: {},
      userDataDir
    }).env
  const packagedEnv = buildServeEnv('production')
  const currentBuildEnv = buildServeEnv('development')
  const mainPath = path.join(process.cwd(), 'out', 'main', 'index.js')
  const port = await reserveLoopbackPort()
  const serveFlags = [
    '--serve',
    '--serve-json',
    '--serve-port',
    String(port),
    '--serve-pairing-address',
    '127.0.0.1'
  ]
  const launch = <T>(
    parseLine: (line: string) => T | null,
    useCurrentBuild = false
  ): Promise<ReadyProcess<T>> =>
    spawnUntilReady({
      label: useCurrentBuild ? 'current orca serve' : 'packaged orca serve',
      program: useCurrentBuild ? resolveElectronExecutable(process.cwd()) : executablePath,
      args: [
        ...(useCurrentBuild
          ? getOrcaElectronLaunchArgs(mainPath, false)
          : process.platform === 'linux'
            ? // Raw spawn needs --no-sandbox because extracted Linux chrome-sandbox lacks root ownership.
              ['--no-sandbox']
            : []),
        ...serveFlags
      ],
      env: useCurrentBuild ? currentBuildEnv : packagedEnv,
      timeoutMs: 120_000,
      parseReady: (stdout) => {
        for (const line of stdout.split('\n')) {
          const parsed = parseLine(line)
          if (parsed !== null) {
            return parsed
          }
        }
        return null
      }
    })
  let serve: ReadyProcess<unknown> | null = null
  const cleanup = async (): Promise<void> => {
    const failures = await collectCleanupFailures([
      () => serve?.stop(),
      () => cleanupE2EDaemons(userDataDir),
      () => removePackagedProfile(userDataDir)
    ])
    serve = null
    if (failures.length > 0) {
      throw new AggregateError(failures, 'Failed to clean up packaged serve host')
    }
  }
  try {
    const first = await launch(parseHeadlessPairedRuntimePairingOffer)
    serve = first
    return {
      offer: first.ready,
      client: new RuntimeClient(userDataDir, 30_000),
      userDataDir,
      restart: async (options = {}) => {
        await serve?.stop()
        serve = null
        serve = await launch(
          (line) => (isHeadlessPairedRuntimeServeReadyLine(line) ? true : null),
          options.useCurrentBuild === true
        )
      },
      dispose: cleanup
    }
  } catch (error) {
    await cleanup()
    throw error
  }
}
