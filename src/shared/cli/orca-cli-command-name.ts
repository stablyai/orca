import {
  CLI_COMMAND_NAME,
  WINDOWS_CLI_COMMAND_NAME
} from '../app-lifecycle/identity/product-identity'

export function getOrcaCliCommandNameForPlatform(platform: NodeJS.Platform): string {
  return platform === 'win32' ? WINDOWS_CLI_COMMAND_NAME : CLI_COMMAND_NAME
}

/**
 * Kairo's command name is its own on every platform, so Linux never needs the old `orca-ide`
 * dodge around GNOME's screen reader. Kept so callers keep a single branch point.
 */
export function skipsLinuxOrcaCliRename(_isRemote: boolean | undefined): boolean {
  return true
}
