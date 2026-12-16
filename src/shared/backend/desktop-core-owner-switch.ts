// COMPAT(desktop-core-owner): internal startup switch; delete with the main-owned path at flip.
export type DesktopCoreOwner = 'main' | 'backend'
export const DESKTOP_CORE_OWNER_ENV = 'ORCA_DESKTOP_CORE_OWNER'

export function readDesktopCoreOwner(
  env: Record<string, string | undefined> | undefined = typeof process !== 'undefined'
    ? process.env
    : undefined,
  warn: (message: string) => void = (message) => console.warn(message)
): DesktopCoreOwner {
  const raw = env?.[DESKTOP_CORE_OWNER_ENV]?.trim() ?? ''
  if (raw === '' || raw === 'main') {
    return 'main'
  }
  if (raw === 'backend') {
    return 'backend'
  }
  warn(`[desktop-core-owner] unknown ${DESKTOP_CORE_OWNER_ENV} ${JSON.stringify(raw)}; using main`)
  return 'main'
}

export const BACKEND_OWNER_ARGUMENT = '--orca-desktop-core-owner=backend'

export const ORCA_DESKTOP_CORE_OWNER: DesktopCoreOwner =
  typeof process !== 'undefined' && process.type === 'renderer'
    ? process.argv.includes(BACKEND_OWNER_ARGUMENT)
      ? 'backend'
      : 'main'
    : readDesktopCoreOwner()
export const ORCA_DESKTOP_CORE_OWNER_IS_BACKEND = ORCA_DESKTOP_CORE_OWNER === 'backend'
