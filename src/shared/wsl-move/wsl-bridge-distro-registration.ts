/** A registered WSL distro as the bridge cards need it: registered at all, and its WSL version. */
export type WslBridgeDistroRegistration = {
  name: string
  /** Null when the registry did not say. */
  version: 1 | 2 | null
}
