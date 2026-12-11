import type { ElectronApplication } from '@stablyai/playwright-test'
import { installMainStartedPaneSpawnOracle } from './main-started-pane-spawn-oracle'

/** Constant stub kept until S7 removes remaining spec guards. */
export const LAYOUT_OWNER_SWITCH_ON = true

/** Installs the main-started pane spawn oracle for desktop launches. */
export async function expectAppTookLayoutOwner(app: ElectronApplication): Promise<void> {
  await installMainStartedPaneSpawnOracle(app)
}

/** No-op stub kept until S7 removes remaining spec imports. */
export async function expectServerTookLayoutOwner(..._args: unknown[]): Promise<void> {}
