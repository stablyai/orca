import type { NodeRuntimeTarget } from '../../node-runtime/node-runtime-pin'

// Keep optional payloads outside the legacy root-level driver lookup and identity.
export const ORCAD_BROWSER_DRIVER_DIRNAME = '.browser-driver'
export const ORCAD_BROWSER_DRIVER_CHECKSUM_FILENAME = '.sha256'

export function orcadAgentBrowserTargetName(target: NodeRuntimeTarget): string {
  const [platform, arch] = target.split('-')
  return orcadAgentBrowserNativeName(platform, arch, target.endsWith('-musl') ? 'musl' : 'glibc')
}

export function orcadAgentBrowserNativeName(
  platformName: string,
  architecture: string,
  linuxLibc: 'glibc' | 'musl' = 'glibc'
): string {
  const ext = platformName === 'win32' ? '.exe' : ''
  const platformToken =
    platformName === 'linux' && linuxLibc === 'musl' ? 'linux-musl' : platformName
  return `agent-browser-${platformToken}-${architecture}${ext}`
}

/** Where pnpm installs a target's driver; agent-browser 0.43+ ships each one as an optional package. */
export function agentBrowserDependencyBinaryPath(
  platformName: NodeJS.Platform,
  architecture: string,
  linuxLibc: 'glibc' | 'musl' = 'glibc'
): string[] {
  const target =
    platformName === 'win32'
      ? 'win32-x64-msvc'
      : platformName === 'linux'
        ? `linux-${architecture}-${linuxLibc === 'musl' ? 'musl' : 'gnu'}`
        : `${platformName}-${architecture}`
  const file = platformName === 'win32' ? 'agent-browser.exe' : 'agent-browser'
  return ['node_modules', '@agent-browser', `cli-${target}`, 'bin', file]
}
