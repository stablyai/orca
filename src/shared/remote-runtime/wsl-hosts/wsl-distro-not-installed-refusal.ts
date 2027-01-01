// A read of a `\\wsl.localhost\<distro>` path whose distro the registry no longer lists. The text is
// the contract: only the message survives IPC, and the window swaps it for its localized copy.

export function wslDistroNotInstalledMessage(distro: string): string {
  return `WSL distro '${distro}' is not installed.`
}

const NOT_INSTALLED_REFUSAL = /WSL distro '([^'\r\n]+)' is not installed\./

/** The distro a not-installed refusal names, or null for any other text. */
export function findWslDistroNotInstalledRefusal(text: string): string | null {
  return NOT_INSTALLED_REFUSAL.exec(text)?.[1] ?? null
}

/** The window reports wsl.exe's not-registered refusal; main confirms it with the registry. */
export const WSL_CONFIRM_UNREGISTERED_DISTRO_CHANNEL = 'wsl:confirmUnregisteredDistro'
