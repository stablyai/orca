// COMPAT(desktop-core-owner): internal startup switch; delete with the main-owned path at flip.
// Read once per process; off by default so shipped behavior stays unchanged until enabled.

export type DesktopCoreOwner = 'main' | 'backend'

export const DESKTOP_CORE_OWNER_ENV = 'ORCA_DESKTOP_CORE_OWNER'

export function parseDesktopCoreOwner(value: unknown): DesktopCoreOwner | null {
  const word = typeof value === 'string' ? value.trim() : ''
  return word === 'main' || word === 'backend' ? word : null
}

export function readDesktopCoreOwner(
  env: Record<string, string | undefined> | undefined = typeof process !== 'undefined'
    ? process.env
    : undefined,
  warn: (message: string) => void = (message) => console.warn(message)
): DesktopCoreOwner {
  const raw = env?.[DESKTOP_CORE_OWNER_ENV]
  if (raw === undefined || raw.trim() === '') {
    return 'main'
  }
  const owner = parseDesktopCoreOwner(raw)
  if (!owner) {
    warn(
      `[desktop-core-owner] unknown ${DESKTOP_CORE_OWNER_ENV} ${JSON.stringify(raw)}; using main`
    )
  }
  return owner ?? 'main'
}

export const ORCA_DESKTOP_CORE_OWNER: DesktopCoreOwner = readDesktopCoreOwner()
export const ORCA_DESKTOP_CORE_OWNER_IS_BACKEND = ORCA_DESKTOP_CORE_OWNER === 'backend'
