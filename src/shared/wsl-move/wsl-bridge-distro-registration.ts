/** Docker Desktop's distros can't be hosts, so the bridge's list leaves them out. */
export function isUserWslDistro(distro: string): boolean {
  return !distro.trim().toLowerCase().startsWith('docker-desktop')
}

/** A registered WSL distro as the bridge cards need it: registered at all, and its WSL version. */
export type WslBridgeDistroRegistration = {
  /** Empty for an entry the registry has no name for yet: any distro may be that one. */
  name: string
  /** Null when the registry did not say. */
  version: 1 | 2 | null
}
