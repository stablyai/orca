export const WSL_PROJECT_NEEDS_HOST_KIND = 'wsl_project_needs_host'

export type WslProjectNeedsHostRefusal = {
  kind: typeof WSL_PROJECT_NEEDS_HOST_KIND
  distro: string
  linuxPath: string
}

/** A new project inside a distro while the bridge is offline: only the distro's host can take it. */
export class WslProjectNeedsHostError extends Error {
  readonly data: WslProjectNeedsHostRefusal

  constructor(distro: string, linuxPath: string) {
    super(
      `Orca can't add projects in WSL distro '${distro}' from Windows anymore. Add ${linuxPath} on the ${distro} host instead. No ${distro} host yet? In Orca on the Windows PC, choose Add Project and pick this folder.`
    )
    this.name = 'WslProjectNeedsHostError'
    this.data = { kind: WSL_PROJECT_NEEDS_HOST_KIND, distro, linuxPath }
  }
}

export function readWslProjectNeedsHostRefusal(data: unknown): WslProjectNeedsHostRefusal | null {
  if (typeof data !== 'object' || data === null || !('kind' in data)) {
    return null
  }
  return data.kind === WSL_PROJECT_NEEDS_HOST_KIND &&
    'distro' in data &&
    typeof data.distro === 'string' &&
    'linuxPath' in data &&
    typeof data.linuxPath === 'string'
    ? { kind: WSL_PROJECT_NEEDS_HOST_KIND, distro: data.distro, linuxPath: data.linuxPath }
    : null
}
