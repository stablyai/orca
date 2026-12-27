const PLATFORM_LABELS: Record<NodeJS.Platform, string> = {
  aix: 'AIX',
  android: 'Android',
  cygwin: 'Cygwin',
  darwin: 'macOS',
  freebsd: 'FreeBSD',
  haiku: 'Haiku',
  linux: 'Linux',
  netbsd: 'NetBSD',
  openbsd: 'OpenBSD',
  sunos: 'Solaris',
  win32: 'Windows'
}

const LABELS_BY_NAME: ReadonlyMap<string, string> = new Map(Object.entries(PLATFORM_LABELS))

export function isHostPlatform(value: unknown): value is NodeJS.Platform {
  return typeof value === 'string' && LABELS_BY_NAME.has(value)
}

/** Takes any reported platform string, so a peer's unknown value reads as no label. */
export function hostPlatformDisplayName(platform: string | null | undefined): string | null {
  return platform ? (LABELS_BY_NAME.get(platform) ?? null) : null
}
