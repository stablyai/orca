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

export function readDesktopCoreOwnerEnvOverride(
  env: Record<string, string | undefined> | undefined = typeof process !== 'undefined'
    ? process.env
    : undefined,
  warn: (message: string) => void = (message) => console.warn(message)
): DesktopCoreOwner | null {
  const raw = env?.[DESKTOP_CORE_OWNER_ENV]?.trim() ?? ''
  if (raw === '') {
    return null
  }
  return readDesktopCoreOwner(env, warn)
}

export const BACKEND_PREVIEW_ARGUMENT = '--orca-backend-server-preview'
export const BACKEND_DOCUMENT_IPC_ARGUMENT = '--orca-backend-document-ipc'
export const BACKEND_OWNER_ARGUMENT = '--orca-desktop-core-owner=backend'

export const ORCA_DESKTOP_CORE_OWNER: DesktopCoreOwner =
  typeof process !== 'undefined' && process.type === 'renderer'
    ? process.argv.includes(BACKEND_OWNER_ARGUMENT)
      ? 'backend'
      : 'main'
    : readDesktopCoreOwner()
export const ORCA_DESKTOP_CORE_OWNER_IS_BACKEND = ORCA_DESKTOP_CORE_OWNER === 'backend'

let processDesktopCoreOwner: DesktopCoreOwner | null = null

export function setDesktopCoreOwnerForProcess(owner: DesktopCoreOwner | null): void {
  processDesktopCoreOwner = owner
}

export function getDesktopCoreOwner(): DesktopCoreOwner {
  if (processDesktopCoreOwner !== null) {
    return processDesktopCoreOwner
  }
  if (typeof process !== 'undefined' && process.type === 'renderer') {
    return process.argv.includes(BACKEND_OWNER_ARGUMENT) ? 'backend' : 'main'
  }
  return readDesktopCoreOwner()
}

export function isDesktopCoreOwnerBackend(): boolean {
  return getDesktopCoreOwner() === 'backend'
}
