import { appendFileSync } from 'node:fs'
import type { ElectronApplication, Page } from '@stablyai/playwright-test'
import {
  DEFAULT_LAYOUT_OWNER,
  parseLayoutOwner
} from '../../../src/shared/workspace-layout/layout-owner-startup'
import { installMainStartedPaneSpawnOracle } from './main-started-pane-spawn-oracle'

const expectedOwner = (setting: string | undefined): 'main' | 'window' =>
  parseLayoutOwner(setting) ?? DEFAULT_LAYOUT_OWNER

/** Whether this run starts the app and its servers on the main-owned layout path. */
export const LAYOUT_OWNER_SWITCH_ON = expectedOwner(process.env.ORCA_LAYOUT_OWNER) === 'main'

type LaunchEnv = Record<string, string | undefined>

/** Which process a check read; the lane requires a `main` record of each kind it runs. */
export type LayoutOwnerProcessKind = 'desktop' | 'electron-server' | 'orcad' | 'cli-server'

/**
 * The path the process itself reported, appended to ORCA_E2E_LAYOUT_OWNER_LOG for the lane's check.
 * `override`: the spec launched it with a setting other than the run's, as the isolation spec does.
 */
export function recordProcessOwner(
  kind: LayoutOwnerProcessKind,
  owner: string,
  setting: 'ORCA_LAYOUT_OWNER' | 'ORCA_SERVER_LAYOUT_OWNER',
  launchEnv: LaunchEnv
): void {
  const log = process.env.ORCA_E2E_LAYOUT_OWNER_LOG
  if (log) {
    const override = expectedOwner(launchEnv[setting]) !== expectedOwner(process.env[setting])
    appendFileSync(log, `${JSON.stringify({ kind, owner, override })}\n`)
  }
}

/** A setting the app did not take would turn every switch-on spec into a silent switch-off run. */
export async function expectAppTookLayoutOwner(
  app: ElectronApplication,
  launchEnv: LaunchEnv,
  page?: Page
): Promise<void> {
  const expected = expectedOwner(launchEnv.ORCA_LAYOUT_OWNER)
  const host = await app.evaluate(() => process.env.ORCA_LAYOUT_OWNER_RESOLVED)
  const renderer = page ? await page.evaluate(() => window.__orcaLayoutOwner ?? null) : expected
  recordProcessOwner(
    'desktop',
    host === renderer ? String(host) : `${host}/${renderer}`,
    'ORCA_LAYOUT_OWNER',
    launchEnv
  )
  if (host !== expected || renderer !== expected) {
    throw new Error(
      `Layout owner did not take effect: expected ${expected}, main ${String(host)}, renderer ${String(renderer)}`
    )
  }
  if (expected === 'main') {
    await installMainStartedPaneSpawnOracle(app)
  }
}

/** Servers read their own setting, never the desktop's. */
export async function expectServerTookLayoutOwner(
  app: ElectronApplication,
  launchEnv: LaunchEnv
): Promise<void> {
  const expected = expectedOwner(launchEnv.ORCA_SERVER_LAYOUT_OWNER)
  const host = await app.evaluate(() => process.env.ORCA_LAYOUT_OWNER_RESOLVED)
  recordProcessOwner('electron-server', String(host), 'ORCA_SERVER_LAYOUT_OWNER', launchEnv)
  if (host !== expected) {
    throw new Error(
      `Server layout owner did not take effect: expected ${expected}, got ${String(host)}`
    )
  }
}

/** For a server with no Electron handle (orcad, `orca serve`): its advertised capability shows the path it took. */
export async function expectRuntimeTookLayoutOwner(
  client: { call<T>(method: string): Promise<{ result: T }> },
  launchEnv: LaunchEnv,
  kind: LayoutOwnerProcessKind = 'cli-server'
): Promise<void> {
  const expected = expectedOwner(launchEnv.ORCA_SERVER_LAYOUT_OWNER)
  const status = await client.call<{ capabilities?: string[] }>('status.get')
  const capabilities = status.result.capabilities ?? []
  const host = capabilities.includes('layout.intents.v1') ? 'main' : 'window'
  recordProcessOwner(
    kind,
    capabilities.length === 0 ? 'unknown' : host,
    'ORCA_SERVER_LAYOUT_OWNER',
    launchEnv
  )
  if (capabilities.length === 0 || host !== expected) {
    throw new Error(
      `Server layout owner did not take effect: expected ${expected}, capabilities say ${host}`
    )
  }
}

/** The browser client copies the host that serves it, through the meta tag the host adds. */
export async function expectWebClientTookLayoutOwner(
  hostApp: ElectronApplication,
  page: Page
): Promise<void> {
  const host = await hostApp.evaluate(() => process.env.ORCA_LAYOUT_OWNER_RESOLVED)
  await page.waitForLoadState('domcontentloaded')
  const client = await page.evaluate(
    (fallback) =>
      document.querySelector('meta[name="orca-layout-owner"]')?.getAttribute('content') ?? fallback,
    DEFAULT_LAYOUT_OWNER
  )
  if (client !== host) {
    throw new Error(`Web client layout owner ${client} differs from its host's ${String(host)}`)
  }
}
